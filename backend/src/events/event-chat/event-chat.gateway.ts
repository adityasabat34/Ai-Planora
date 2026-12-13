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
import { NotificationsService, type UnreadChatUpdate } from '../../notifications/notifications.service.js';
import { UsersService } from '../../users/users.service.js';
import {
  eventChatParticipantIds, eventChatParticipantsSelect, lockChatEvent, visibleEventWhere, visibleGroupEventWhere,
} from '../event-access.js';
import { EventChatDeliveryService, type ChatReceipt, type ChatReceiptKind } from './event-chat-delivery.service.js';
import { chatMessageForSocket, type MessageDeliveryStatus, type SavedChatMessage } from './event-chat-message.js';

type RoomResult = { ok: true } | {
  ok: false;
  code: 'INVALID_EVENT_ID' | 'EVENT_CHAT_NOT_FOUND' | 'JOIN_CANCELLED' | 'CHAT_UNAVAILABLE';
};

type AuthRenewalResult = { ok: true; expiresAt: number } | {
  ok: false;
  code: 'INVALID_ACCESS_TOKEN' | 'AUTH_EXPIRED';
};

type ReceiptFailure = {
  ok: false;
  code: 'AUTH_EXPIRED' | 'INVALID_EVENT_ID' | 'INVALID_MESSAGE_ID' | 'CHAT_NOT_JOINED' | 'MESSAGE_NOT_FOUND' | 'CHAT_UNAVAILABLE';
};
type DeliveryAcknowledgmentResult = { ok: true; deliveredAt: string } | ReceiptFailure;
type ReadAcknowledgmentResult = { ok: true; readAt: string } | ReceiptFailure;

type RoomRequest = (body: { eventId: string }, acknowledge: (result: RoomResult) => void) => void;
type ReceiptRequest<TResult> = (body: { eventId: string; messageId: string }, acknowledge: (result: TResult) => void) => void;
type ClientEvents = {
  'chat:join': RoomRequest;
  'chat:leave': RoomRequest;
  'chat:renew-auth': (body: { accessToken: string }, acknowledge: (result: AuthRenewalResult) => void) => void;
  'chat:ack-delivery': ReceiptRequest<DeliveryAcknowledgmentResult>;
  'chat:ack-read': ReceiptRequest<ReadAcknowledgmentResult>;
};
type PresenceUpdate = { eventId: string; userId: string; online: boolean };
type DeliveryReceiptUpdate = { eventId: string; messageId: string; recipientId: string; deliveredAt: string };
type ViewOncePhotoIds = { eventId: string; messageId: string; attachmentId: string };
type PhotoOpenedUpdate = ViewOncePhotoIds & { openedAt: string };
type PhotoSeenUpdate = ViewOncePhotoIds & { recipientId: string; seenAt: string };
type ServerEvents = {
  'chat:message': (message: ReturnType<typeof chatMessageForSocket> & { deliveryStatus?: MessageDeliveryStatus }) => void;
  'chat:delivery-receipt': (update: DeliveryReceiptUpdate) => void;
  'chat:read-receipt': (update: DeliveryReceiptUpdate & { readAt: string }) => void;
  'chat:view-once-opened': (update: PhotoOpenedUpdate) => void;
  'chat:seen-receipt': (update: PhotoSeenUpdate) => void;
  'chat:unread-count': (update: UnreadChatUpdate) => void;
  'chat:delivery-status': (update: { eventId: string; messageId: string; deliveryStatus: 'DELIVERED' }) => void;
  'chat:access-revoked': (payload: { eventId: string }) => void;
  'chat:presence-snapshot': (payload: { eventId: string; onlineUserIds: string[] }) => void;
  'chat:presence': (payload: PresenceUpdate) => void;
};
type ConnectionData = {
  userId: string;
  expiresAt: number;
  pendingJoins: Map<string, symbol>;
};
type ChatSocket = Socket<ClientEvents, ServerEvents, Record<never, never>, ConnectionData>;
type ChatNamespace = Namespace<ClientEvents, ServerEvents, Record<never, never>, ConnectionData>;
type UnreadRefresh = { recipientIds: Set<string>; includeAllUnread: boolean };

const EVENT_ROOM_PREFIX = 'event:';

// Build an event:<id> room name for sockets watching the same event.
function roomName(eventId: string) {
  return `${EVENT_ROOM_PREFIX}${eventId.toLowerCase()}`;
}

// Build an account:<id> room name for one account's connected tabs and devices.
function accountRoomName(userId: string) {
  return `account:${userId}`;
}

@WebSocketGateway({ namespace: '/event-chat', transports: ['websocket'] })
export class EventChatGateway implements OnGatewayInit<ChatNamespace>, OnGatewayConnection<ChatSocket> {
  private readonly logger = new Logger(EventChatGateway.name);
  private readonly frontendOrigin: string | undefined;
  private readonly maxConnectionsPerAccount: number;
  private readonly pendingConnections = new Map<string, Map<string, () => void>>();
  private readonly authExpiryTimers = new WeakMap<ChatSocket, NodeJS.Timeout>();
  private readonly watchedEventIds = new Set<string>();
  private readonly pendingPresenceUpdates = new Map<string, symbol>();
  private readonly pendingUnreadUpdates = new Map<string, UnreadRefresh>();
  private namespace?: ChatNamespace;

  constructor(
    private readonly prisma: PrismaService,
    private readonly authTokens: AuthTokensService,
    private readonly users: UsersService,
    private readonly delivery: EventChatDeliveryService,
    private readonly notifications: NotificationsService,
    config: ConfigService,
  ) {
    const frontendUrl = config.get<string>('FRONTEND_INVITATION_URL');
    this.frontendOrigin = frontendUrl && URL.canParse(frontendUrl) ? new URL(frontendUrl).origin : undefined;
    this.maxConnectionsPerAccount = Number(config.get<string>('EVENT_CHAT_MAX_CONNECTIONS_PER_ACCOUNT') ?? '3');
    if (!Number.isSafeInteger(this.maxConnectionsPerAccount) || this.maxConnectionsPerAccount < 1) {
      throw new Error('EVENT_CHAT_MAX_CONNECTIONS_PER_ACCOUNT must be a positive integer');
    }
  }

  //	Sets up authentication before a client can connect and tracks which event rooms are being watched.
  afterInit(namespace: ChatNamespace) {
    this.namespace = namespace;

    //It listens for rooms being created and deleted. When the first socket joins an event room, its event ID goes into watchedEventIds. When the last socket leaves, that ID comes out. This lets the gateway look up presence only for chats someone is currently watching.
    namespace.adapter.on('create-room', (room: string) => {
      if (room.startsWith(EVENT_ROOM_PREFIX)) this.watchedEventIds.add(room.slice(EVENT_ROOM_PREFIX.length));
    });
    namespace.adapter.on('delete-room', (room: string) => {
      if (room.startsWith(EVENT_ROOM_PREFIX)) this.watchedEventIds.delete(room.slice(EVENT_ROOM_PREFIX.length));
    });

    namespace.use((socket, next) => {
      void this.authenticate(socket).then(
        account => {
          if (socket.conn.readyState !== 'open' || account.expiresAt <= Date.now()) {
            next(new Error('Unauthorized'));
            return;
          }
          if (!this.tryReserveConnection(socket, account.userId)) {
            next(Object.assign(new Error('Connection limit reached. Close a Planora tab or disconnect a device.'), {
              data: { code: 'CONNECTION_LIMIT_REACHED' },
            }));
            return;
          }
          socket.data = { ...account, pendingJoins: new Map() };
          next();
        },
        () => next(new Error('Unauthorized')),
      );
    });
  }


  //	Registers the socket under its account, starts its expiry timer, and sets up disconnect cleanup.
  handleConnection(socket: ChatSocket) {
    const { userId } = socket.data;
    const releaseReservation = this.pendingConnections.get(userId)?.get(socket.id);
    if (!releaseReservation || !this.hasUnexpiredAuth(socket)) {
      releaseReservation?.();
      socket.disconnect();
      return;
    }

    const room = accountRoomName(userId);
    const rooms = socket.nsp.adapter.rooms;
    //Check if this is the user's first connection
    const firstConnection = !rooms.has(room);
    socket.once('disconnect', () => {
      clearTimeout(this.authExpiryTimers.get(socket));
      this.authExpiryTimers.delete(socket);
      if (!rooms.has(room)) void this.broadcastPresence(userId, false);
    });
    this.scheduleAuthExpiry(socket);

    // Socket.IO joins this room synchronously with its in-memory adapter and removes closed sockets.
    void socket.join(room);
    releaseReservation();
    if (firstConnection) void this.broadcastPresence(userId, true);
  }

  //Verifies the fresh token belongs to the same account and moves the socket’s deadline forward.
  @SubscribeMessage('chat:renew-auth')
  async renewAuth(
    @ConnectedSocket() socket: ChatSocket,
    @MessageBody('accessToken') accessToken: unknown,
  ): Promise<AuthRenewalResult> {
    if (!this.hasUnexpiredAuth(socket)) return { ok: false, code: 'AUTH_EXPIRED' };
    if (typeof accessToken !== 'string' || accessToken.length === 0) {
      return { ok: false, code: 'INVALID_ACCESS_TOKEN' };
    }

    const claims = await this.authTokens.verifyAccessTokenClaims(accessToken).catch(() => null);
    const now = Date.now();
    if (!this.hasUnexpiredAuth(socket, now)) return { ok: false, code: 'AUTH_EXPIRED' };
    if (!claims || claims.userId.toLowerCase() !== socket.data.userId || claims.expiresAt <= now) {
      return { ok: false, code: 'INVALID_ACCESS_TOKEN' };
    }

    // Another renewal may have advanced the deadline during token verification.
    if (claims.expiresAt > socket.data.expiresAt) {
      socket.data.expiresAt = claims.expiresAt;
      this.scheduleAuthExpiry(socket);
    }
    return { ok: true, expiresAt: socket.data.expiresAt };
  }

  @SubscribeMessage('chat:join')
  async join(
    @ConnectedSocket() socket: ChatSocket,
    @MessageBody('eventId') eventId: unknown,
  ): Promise<RoomResult> {
    if (typeof eventId !== 'string' || !isUUID(eventId)) return { ok: false, code: 'INVALID_EVENT_ID' };

    const room = roomName(eventId);
    const attempt = Symbol();
    const { pendingJoins, userId } = socket.data;
    const joinIsCurrent = () => this.hasUnexpiredAuth(socket) && pendingJoins.get(room) === attempt;
    pendingJoins.set(room, attempt);
    try {
      return await this.prisma.$transaction<RoomResult>(async tx => {
        const lockedEvent = await lockChatEvent(tx, eventId);
        if (!lockedEvent) return { ok: false, code: 'EVENT_CHAT_NOT_FOUND' };
        const event = await tx.event.findUnique({
          where: visibleGroupEventWhere(lockedEvent.id, userId),
          select: { id: true, ...eventChatParticipantsSelect },
        });
        if (!event) return { ok: false, code: 'EVENT_CHAT_NOT_FOUND' };
        if (!joinIsCurrent()) return { ok: false, code: 'JOIN_CANCELLED' };

        // The in-memory room join shares the event lock so a concurrent removal can evict it.
        await socket.join(room);
        if (!joinIsCurrent() || !socket.rooms.has(room)) return { ok: false, code: 'JOIN_CANCELLED' };
        const now = Date.now();
        const onlineUserIds = [...eventChatParticipantIds(event)].filter(id => this.isOnline(id, now));
        socket.emit('chat:presence-snapshot', { eventId: event.id, onlineUserIds });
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

  @SubscribeMessage('chat:ack-delivery')
  async acknowledgeDelivery(
    @ConnectedSocket() socket: ChatSocket,
    @MessageBody('eventId') eventId: unknown,
    @MessageBody('messageId') messageId: unknown,
  ): Promise<DeliveryAcknowledgmentResult> {
    const result = await this.recordReceipt(socket, eventId, messageId, 'delivery');
    if (!result.ok) return result;
    return { ok: true, deliveredAt: result.receipt.deliveredAt.toISOString() };
  }

  @SubscribeMessage('chat:ack-read')
  async acknowledgeRead(
    @ConnectedSocket() socket: ChatSocket,
    @MessageBody('eventId') eventId: unknown,
    @MessageBody('messageId') messageId: unknown,
  ): Promise<ReadAcknowledgmentResult> {
    const result = await this.recordReceipt(socket, eventId, messageId, 'read');
    if (!result.ok) return result;
    const { readAt } = result.receipt;
    if (!readAt) return { ok: false, code: 'CHAT_UNAVAILABLE' };
    return { ok: true, readAt: readAt.toISOString() };
  }

  broadcastSavedMessage(message: SavedChatMessage, recipients: ReadonlySet<string>, deliveryStatus: MessageDeliveryStatus) {
    const now = Date.now();
    const senderSockets: string[] = [];
    const recipientSockets: string[] = [];
    for (const socket of this.socketsInRoom(roomName(message.eventId))) {
      if (!this.hasUnexpiredAuth(socket, now)) continue;
      if (socket.data.userId === message.sender.id) senderSockets.push(socket.id);
      else if (recipients.has(socket.data.userId)) recipientSockets.push(socket.id);
    }

    try {
      if (senderSockets.length > 0) {
        this.namespace?.to(senderSockets).emit('chat:message', { ...chatMessageForSocket(message, 'sender'), deliveryStatus });
      }
      if (recipientSockets.length > 0) {
        this.namespace?.to(recipientSockets).emit('chat:message', chatMessageForSocket(message, 'recipient'));
      }
    } catch {
      this.logger.warn(`Unable to broadcast saved chat message ${message.id}`);
    }
    if (message.text !== '') this.refreshUnreadCounts(message.eventId, recipients);
  }

  broadcastPhotoOpened(recipientId: string, update: PhotoOpenedUpdate) {
    const now = Date.now();
    const socketIds = this.socketsInRoom(accountRoomName(recipientId.toLowerCase()))
      .filter(socket => this.hasUnexpiredAuth(socket, now))
      .map(({ id }) => id);
    if (socketIds.length === 0) return;
    try {
      this.namespace?.to(socketIds).emit('chat:view-once-opened', update);
    } catch {
      this.logger.warn(`Unable to broadcast photo opening for message ${update.messageId}`);
    }
  }

  broadcastPhotoSeen(senderId: string, update: PhotoSeenUpdate) {
    const socketIds = this.receiptSocketIds(senderId, update.eventId);
    if (socketIds.length === 0) return;
    try {
      this.namespace?.to(socketIds).emit('chat:seen-receipt', update);
    } catch {
      this.logger.warn(`Unable to broadcast seen receipt for message ${update.messageId}`);
    }
  }

  private async recordReceipt(
    socket: ChatSocket, eventId: unknown, messageId: unknown, kind: ChatReceiptKind,
  ): Promise<{ ok: true; receipt: ChatReceipt } | ReceiptFailure> {
    if (!this.hasUnexpiredAuth(socket)) return { ok: false, code: 'AUTH_EXPIRED' };
    if (typeof eventId !== 'string' || !isUUID(eventId)) return { ok: false, code: 'INVALID_EVENT_ID' };
    if (typeof messageId !== 'string' || !isUUID(messageId)) return { ok: false, code: 'INVALID_MESSAGE_ID' };
    if (kind === 'read' && !socket.rooms.has(roomName(eventId))) return { ok: false, code: 'CHAT_NOT_JOINED' };

    try {
      const receipt = await this.delivery.acknowledge(eventId, messageId, socket.data.userId, kind);
      if (!receipt) return { ok: false, code: 'MESSAGE_NOT_FOUND' };
      this.broadcastReceipt(receipt);
      // The reader's bell must update even if the sender can no longer see this event.
      if (receipt.unreadCountChanged) this.refreshUnreadCounts(eventId, [socket.data.userId]);
      return { ok: true, receipt };
    } catch {
      this.logger.warn(`Unable to save chat ${kind} acknowledgment`);
      return { ok: false, code: 'CHAT_UNAVAILABLE' };
    }
  }

  private broadcastReceipt({ deliveredAt, readAt, firstRead, senderUpdate }: ChatReceipt) {
    if (!senderUpdate) return;
    const { eventId, messageId, senderId, recipientId, firstDelivery, completedDelivery } = senderUpdate;
    const socketIds = this.receiptSocketIds(senderId, eventId);
    if (socketIds.length === 0) return;

    try {
      const sender = this.namespace?.to(socketIds);
      const update = { eventId, messageId, recipientId, deliveredAt: deliveredAt.toISOString() };
      if (firstDelivery) sender?.emit('chat:delivery-receipt', update);
      if (firstRead && readAt) sender?.emit('chat:read-receipt', { ...update, readAt: readAt.toISOString() });
      if (completedDelivery) sender?.emit('chat:delivery-status', { eventId, messageId, deliveryStatus: 'DELIVERED' });
    } catch {
      this.logger.warn(`Unable to broadcast receipts for chat message ${messageId}`);
    }
  }

  private receiptSocketIds(senderId: string, eventId: string) {
    // Only the sender's authenticated tabs currently watching this event can see receipts.
    const now = Date.now();
    const room = roomName(eventId);
    return this.socketsInRoom(accountRoomName(senderId))
      .filter(socket => socket.rooms.has(room) && this.hasUnexpiredAuth(socket, now))
      .map(({ id }) => id);
  }

  // Sends and reads already know the affected accounts. Event-wide changes also affect
  // people with unread messages who are connected but have never joined this event room.
  refreshUnreadCounts(id: string, recipients?: Iterable<string>) {
    if (!this.namespace?.sockets.size) return;
    const eventId = id.toLowerCase();
    const current = this.pendingUnreadUpdates.get(eventId);
    const pending = current ?? { recipientIds: new Set<string>(), includeAllUnread: false };
    if (recipients) {
      for (const recipientId of recipients) pending.recipientIds.add(recipientId);
    } else {
      pending.includeAllUnread = true;
    }
    if (current || (!pending.includeAllUnread && !pending.recipientIds.size)) return;
    this.pendingUnreadUpdates.set(eventId, pending);
    void this.broadcastUnreadCounts(eventId, pending);
  }

  private async unreadTargets(eventId: string, { recipientIds, includeAllUnread }: UnreadRefresh) {
    if (includeAllUnread) {
      // Include soft-deleted events here so their previous bell entries can be cleared.
      const accounts = await this.prisma.user.findMany({
        where: {
          OR: [{ events: { some: { id: eventId } } }, { eventMemberships: { some: { eventId } } }],
          chatMessageRecipients: { some: { readAt: null, message: { eventId } } },
        },
        select: { id: true },
      });
      for (const account of accounts) recipientIds.add(account.id);
    }

    // A reconnect loads fresh state over HTTP. Never replay a lookup from an older connection to it.
    const targets = new Map<string, ChatSocket[]>();
    const now = Date.now();
    for (const id of recipientIds) {
      const sockets = this.socketsInRoom(accountRoomName(id)).filter(socket => this.hasUnexpiredAuth(socket, now));
      if (sockets.length) targets.set(id, sockets);
    }
    return targets;
  }

  private async broadcastUnreadCounts(eventId: string, pending: UnreadRefresh) {
    // Run one lookup at a time per event. Combine changes arriving during the lookup
    // into the next batch so an older count can never overwrite a newer one.
    while (pending.includeAllUnread || pending.recipientIds.size) {
      const batch = { ...pending };
      pending.recipientIds = new Set();
      pending.includeAllUnread = false;
      try {
        const targets = await this.unreadTargets(eventId, batch);
        if (!targets.size) continue;
        const updates = await this.notifications.unreadChatUpdates(eventId, [...targets.keys()]);
        const now = Date.now();
        for (const [recipientId, sockets] of targets) {
          // A read, edit or revocation may have committed while this query was running.
          if (pending.includeAllUnread) pending.recipientIds.add(recipientId);
          if (pending.recipientIds.has(recipientId)) continue;
          const update: UnreadChatUpdate = updates.get(recipientId) ?? { eventId, unreadCount: 0 };
          for (const socket of sockets) {
            if (this.hasUnexpiredAuth(socket, now)) socket.emit('chat:unread-count', update);
          }
        }
      } catch {
        this.logger.warn(`Unable to update unread counts for event ${eventId}`);
      }
    }
    this.pendingUnreadUpdates.delete(eventId);
  }

  revokeAccess(eventId: string, userId?: string) {
    const room = roomName(eventId);
    const normalizedEventId = eventId.toLowerCase();
    const accountId = userId?.toLowerCase();
    this.refreshUnreadCounts(normalizedEventId, accountId ? [accountId] : undefined);
    const socketIds = this.socketsInRoom(room)
      .filter(({ data }) => accountId === undefined || data.userId === accountId)
      .map(({ id }) => id);

    if (socketIds.length > 0) {
      const connections = this.namespace?.to(socketIds);
      connections?.socketsLeave(room);
      connections?.emit('chat:access-revoked', { eventId: normalizedEventId });
    }
    if (accountId !== undefined) {
      this.emitPresence({ eventId: normalizedEventId, userId: accountId, online: false });
      // Refresh an in-flight lookup that may still include this room in the account's memberships.
      if (this.pendingPresenceUpdates.delete(accountId)) {
        void this.broadcastPresence(accountId, this.isOnline(accountId, Date.now()));
      }
    }
  }

  // An account is online while at least one of its sockets has time left on its token.
  private isOnline(userId: string, now: number) {
    return this.socketsInRoom(accountRoomName(userId)).some(({ data }) => data.expiresAt > now);
  }

  // Find the watched chats where this account is a participant and share its online status.
  private async broadcastPresence(userId: string, online: boolean) {
    if (this.watchedEventIds.size === 0) return;
    const update = Symbol();
    this.pendingPresenceUpdates.set(userId, update);
    try {
      const events = await this.prisma.event.findMany({
        where: { id: { in: [...this.watchedEventIds] }, ...visibleEventWhere(userId) },
        select: { id: true, ...eventChatParticipantsSelect },
      });

      // A reconnect can finish before the previous membership query returns.
      if (this.pendingPresenceUpdates.get(userId) !== update || this.isOnline(userId, Date.now()) !== online) return;
      for (const event of events) {
        const participants = eventChatParticipantIds(event);
        if (participants.has(userId)) this.emitPresence({ eventId: event.id, userId, online }, participants);
      }
    } catch {
      this.logger.warn('Unable to broadcast chat presence');
    } finally {
      if (this.pendingPresenceUpdates.get(userId) === update) this.pendingPresenceUpdates.delete(userId);
    }
  }

  // Send the online or offline update to sockets with access that are watching this event.
  private emitPresence(update: PresenceUpdate, participants?: ReadonlySet<string>) {
    const now = Date.now();
    const socketIds = this.socketsInRoom(roomName(update.eventId))
      .filter(({ data }) => data.expiresAt > now && (participants === undefined || participants.has(data.userId)))
      .map(({ id }) => id);
    if (socketIds.length > 0) this.namespace?.to(socketIds).emit('chat:presence', update);
  }

  // Check that the socket is connected and its authentication deadline is in the future.
  private hasUnexpiredAuth(socket: ChatSocket, now = Date.now()) {
    return socket.connected && socket.data.expiresAt > now;
  }

  // Set or replace the timer that disconnects this socket when its token expires.
  private scheduleAuthExpiry(socket: ChatSocket) {
    clearTimeout(this.authExpiryTimers.get(socket));
    const timer = setTimeout(() => {
      if (socket.data.expiresAt <= Date.now()) socket.disconnect();
      else this.scheduleAuthExpiry(socket);
    }, Math.max(0, socket.data.expiresAt - Date.now()));
    this.authExpiryTimers.set(socket, timer.unref());
  }

  // Hold a slot while the socket connects so simultaneous attempts count toward the limit.
  private tryReserveConnection(socket: ChatSocket, userId: string) {
    const pending = this.pendingConnections.get(userId) ?? new Map<string, () => void>();
    const connected = socket.nsp.adapter.rooms.get(accountRoomName(userId))?.size ?? 0;
    if (connected + pending.size >= this.maxConnectionsPerAccount) return false;

    // The transport can close before Socket.IO emits a namespace connection or disconnect event.
    const release = () => {
      socket.conn.off('close', release);
      if (pending.delete(socket.id) && pending.size === 0) this.pendingConnections.delete(userId);
    };
    pending.set(socket.id, release);
    this.pendingConnections.set(userId, pending);
    socket.conn.once('close', release);
    return true;
  }

  // Check the origin, verify the access token from the cookie, and require username setup.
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

  // Look up the connected sockets in this room.
  private socketsInRoom(room: string) {
    const namespace = this.namespace;
    if (!namespace) return [];
    return Array.from(namespace.adapter.rooms.get(room) ?? [], id => namespace.sockets.get(id))
      .filter(socket => socket !== undefined);
  }
}
