import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { lockActiveEvent, visibleEventWhere } from '../event-access.js';
import { chatParticipantSelect } from './event-chat-message.js';

export type ChatReceiptKind = 'delivery' | 'read';
export type ChatReceipt = {
  deliveredAt: Date;
  readAt: Date | null;
  firstRead: boolean;
  unreadCountChanged: boolean;
  senderUpdate: {
    eventId: string;
    messageId: string;
    senderId: string;
    recipientId: string;
    firstDelivery: boolean;
    completedDelivery: boolean;
  } | null;
};

@Injectable()
export class EventChatReceiptsRepository {
  constructor(private readonly prisma: PrismaService) {}

  findPageForSender(eventId: string, messageId: string, senderId: string, take: number, cursor?: string) {
    // Prisma can load relations separately. Keep sender access and this page on one snapshot.
    return this.prisma.$transaction(tx => tx.eventChatMessage.findUnique({
      where: { id: messageId, eventId, senderId, event: visibleEventWhere(senderId) },
      select: {
        attachments: { where: { viewOnce: { isNot: null } }, select: { id: true }, take: 1 },
        recipients: {
          // Include the cursor row so paginateByCursor can verify it belongs to this message.
          ...(cursor && { where: { recipientId: { gte: cursor } } }),
          orderBy: { recipientId: 'asc' },
          take,
          select: {
            recipient: { select: chatParticipantSelect },
            deliveredAt: true,
            readAt: true,
            viewOnceOpenings: { select: { seenAt: true }, take: 1 },
          },
        },
      },
    }), { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  acknowledge(eventId: string, messageId: string, recipientId: string, kind: ChatReceiptKind): Promise<ChatReceipt | null> {
    // Hold the event lock through the receipt write so access cannot change during acknowledgment.
    return this.prisma.$transaction(async tx => {
      const event = await lockActiveEvent(tx, eventId);
      if (!event) return null;

      // Serialize receipts for this message so the last recipient sees all earlier acknowledgments.
      const [lockedMessage] = await tx.$queryRaw<{ id: string; senderId: string; hasText: boolean }[]>`
        SELECT "id", "senderId", "text" <> '' AS "hasText" FROM "EventChatMessage"
        WHERE "id" = ${messageId}::uuid AND "eventId" = ${event.id}::uuid
        FOR NO KEY UPDATE`;
      if (!lockedMessage) return null;

      const where = {
        messageId_recipientId: { messageId: lockedMessage.id, recipientId },
        message: {
          eventId: event.id,
          event: visibleEventWhere(recipientId),
          // A view-once placeholder uses delivery receipts. The viewer reports seen after opening.
          ...(kind === 'read' && { attachments: { none: { viewOnce: { isNot: null } } } }),
        },
      };
      const receipt = await tx.eventChatMessageRecipient.findUnique({
        where, select: { deliveredAt: true, readAt: true },
      });
      if (!receipt) return null;

      // Both acknowledgment types hold the message lock while setting their first timestamps.
      const firstDelivery = receipt.deliveredAt === null;
      const firstRead = kind === 'read' && receipt.readAt === null;
      const acknowledgedAt = new Date();
      const deliveredAt = receipt.deliveredAt ?? acknowledgedAt;
      const readAt = firstRead ? acknowledgedAt : receipt.readAt;
      const savedReceipt = { deliveredAt, readAt, firstRead, unreadCountChanged: firstRead && lockedMessage.hasText };
      if (!firstDelivery && !firstRead) return { ...savedReceipt, senderUpdate: null };

      await tx.eventChatMessageRecipient.update({
        where,
        data: { ...(firstDelivery && { deliveredAt }), ...(firstRead && { readAt }) },
        select: { messageId: true },
      });

      // Keep the recipient's acknowledgment even if the sender has since lost access.
      const senderEvent = await tx.event.findUnique({
        where: { id: event.id, ...visibleEventWhere(lockedMessage.senderId) },
        select: { id: true },
      });
      if (!senderEvent) return { ...savedReceipt, senderUpdate: null };

      const completedDelivery = firstDelivery && await tx.eventChatMessageRecipient.findFirst({
        where: { messageId: lockedMessage.id, deliveredAt: null },
        select: { recipientId: true },
      }) === null;
      return {
        ...savedReceipt,
        senderUpdate: {
          eventId: event.id, messageId: lockedMessage.id, senderId: lockedMessage.senderId, recipientId,
          firstDelivery, completedDelivery,
        },
      };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
