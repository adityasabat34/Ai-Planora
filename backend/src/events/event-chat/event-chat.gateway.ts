import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  ConnectedSocket, MessageBody, SubscribeMessage, WebSocketGateway,
  type OnGatewayConnection, type OnGatewayInit,
} from '@nestjs/websockets';
import { isUUID } from 'class-validator';
import type { Namespace, Socket } from 'socket.io';
import { readAccessTokenCookie } from '../../auth/auth.cookies.js';
import { AuthTokensService } from '../../auth/auth.tokens.service.js';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { UsersService } from '../../users/users.service.js';
import { lockChatEvent, visibleGroupEventWhere } from '../event-access.js';
import type { SavedChatMessage } from './event-chat-message.js';

type RoomResult = { ok: true } | {
  ok: false;
  code: 'INVALID_EVENT_ID' | 'EVENT_CHAT_NOT_FOUND' | 'JOIN_CANCELLED' | 'CHAT_UNAVAILABLE';
};

type RoomRequest = (body: { eventId: string }, acknowledge: (result: RoomResult) => void) => void;
type ClientEvents = {
  'chat:join': RoomRequest;
  'chat:leave': RoomRequest;
};
type ServerEvents = {
  'chat:message': (message: Omit<SavedChatMessage, 'createdAt'> & { createdAt: string }) => void;
  'chat:access-revoked': (payload: { eventId: string }) => void;
};
type ConnectionData = {
  userId: string;
  expiresAt: number;
  pendingJoins: Map<string, symbol>;
};
type ChatSocket = Socket<ClientEvents, ServerEvents, Record<never, never>, ConnectionData>;
type ChatNamespace = Namespace<ClientEvents, ServerEvents, Record<never, never>, ConnectionData>;

function roomName(eventId: string) {
  return `event:${eventId.toLowerCase()}`;
}

@WebSocketGateway({ namespace: '/event-chat', transports: ['websocket'] })
export class EventChatGateway implements OnGatewayInit<ChatNamespace>, OnGatewayConnection<ChatSocket> {
  private readonly logger = new Logger(EventChatGateway.name);
  private readonly frontendOrigin: string | undefined;
  private namespace?: ChatNamespace;

  constructor(
    private readonly prisma: PrismaService,
    private readonly authTokens: AuthTokensService,
    private readonly users: UsersService,
    config: ConfigService,
  ) {
    const frontendUrl = config.get<string>('FRONTEND_INVITATION_URL');
    this.frontendOrigin = frontendUrl && URL.canParse(frontendUrl) ? new URL(frontendUrl).origin : undefined;
  }

  afterInit(namespace: ChatNamespace) {
    this.namespace = namespace;
    namespace.use((socket, next) => {
      void this.authenticate(socket).then(
        account => {
          socket.data = { ...account, pendingJoins: new Map() };
          next();
        },
        () => next(new Error('Unauthorized')),
      );
    });
  }

  handleConnection(socket: ChatSocket) {
    const expiry = setTimeout(() => socket.disconnect(), Math.max(0, socket.data.expiresAt - Date.now()));
    expiry.unref();
    socket.once('disconnect', () => clearTimeout(expiry));
  }

  @SubscribeMessage('chat:join')
  async join(
    @ConnectedSocket() socket: ChatSocket,
    @MessageBody('eventId') eventId: unknown,
  ): Promise<RoomResult> {
    if (typeof eventId !== 'string' || !isUUID(eventId)) return { ok: false, code: 'INVALID_EVENT_ID' };

    const room = roomName(eventId);
    const attempt = Symbol();
    const { pendingJoins, userId, expiresAt } = socket.data;
    pendingJoins.set(room, attempt);
    try {
      return await this.prisma.$transaction<RoomResult>(async tx => {
        const lockedEvent = await lockChatEvent(tx, eventId);
        if (!lockedEvent) return { ok: false, code: 'EVENT_CHAT_NOT_FOUND' };
        const event = await tx.event.findUnique({
          where: visibleGroupEventWhere(lockedEvent.id, userId), select: { id: true },
        });
        if (!event) return { ok: false, code: 'EVENT_CHAT_NOT_FOUND' };
        if (!socket.connected || expiresAt <= Date.now() || pendingJoins.get(room) !== attempt) {
          return { ok: false, code: 'JOIN_CANCELLED' };
        }

        // The in-memory room join shares the event lock so a concurrent removal can evict it.
        await socket.join(room);
        return { ok: true };
      }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
    } catch {
      if (pendingJoins.get(room) === attempt) await socket.leave(room);
      this.logger.warn('Unable to join an event chat room');
      return { ok: false, code: 'CHAT_UNAVAILABLE' };
    } finally {
      if (pendingJoins.get(room) === attempt) pendingJoins.delete(room);
    }
  }

  @SubscribeMessage('chat:leave')
  async leave(
    @ConnectedSocket() socket: ChatSocket,
    @MessageBody('eventId') eventId: unknown,
  ): Promise<RoomResult> {
    if (typeof eventId !== 'string' || !isUUID(eventId)) return { ok: false, code: 'INVALID_EVENT_ID' };
    const room = roomName(eventId);
    socket.data.pendingJoins.delete(room);
    await socket.leave(room);
    return { ok: true };
  }

  broadcastSavedMessage(message: SavedChatMessage, recipients: ReadonlySet<string>) {
    const now = Date.now();
    const socketIds = this.socketsInRoom(roomName(message.eventId))
      .filter(({ data }) => data.expiresAt > now && (
        data.userId === message.sender.id || recipients.has(data.userId)
      ))
      .map(({ id }) => id);
    if (socketIds.length === 0) return;

    try {
      this.namespace?.to(socketIds).emit('chat:message', { ...message, createdAt: message.createdAt.toISOString() });
    } catch {
      this.logger.warn(`Unable to broadcast saved chat message ${message.id}`);
    }
  }

  revokeAccess(eventId: string, userId?: string) {
    const room = roomName(eventId);
    const accountId = userId?.toLowerCase();
    const socketIds = this.socketsInRoom(room)
      .filter(({ data }) => accountId === undefined || data.userId === accountId)
      .map(({ id }) => id);
    if (socketIds.length === 0) return;

    const connections = this.namespace?.to(socketIds);
    connections?.socketsLeave(room);
    connections?.emit('chat:access-revoked', { eventId: eventId.toLowerCase() });
  }

  private async authenticate(socket: ChatSocket) {
    const { origin, cookie } = socket.handshake.headers;
    if (origin !== undefined && origin !== this.frontendOrigin) throw new Error('Unauthorized');
    const accessToken = readAccessTokenCookie(cookie);
    if (!accessToken) throw new Error('Unauthorized');

    const account = await this.authTokens.verifyAccessTokenClaims(accessToken);
    const user = await this.users.getCurrentUser(account.userId);
    if (user.onboardingRequired) throw new Error('Unauthorized');
    return { ...account, userId: user.id };
  }

  private socketsInRoom(room: string) {
    const namespace = this.namespace;
    if (!namespace) return [];
    return Array.from(namespace.adapter.rooms.get(room) ?? [], id => namespace.sockets.get(id))
      .filter(socket => socket !== undefined);
  }
}
