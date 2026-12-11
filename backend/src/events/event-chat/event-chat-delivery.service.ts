import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service.js';
import { Prisma } from '../../generated/prisma/client.js';
import { lockChatEvent, visibleEventWhere } from '../event-access.js';

export type DeliveredChatMessage = { id: string; eventId: string; senderId: string };
export type ChatReceiptKind = 'delivery' | 'read';
export type ChatReceipt = { deliveredAt: Date; readAt: Date | null; completedMessage: DeliveredChatMessage | null };

@Injectable()
export class EventChatDeliveryService {
  constructor(private readonly prisma: PrismaService) {}

  acknowledge(eventId: string, messageId: string, recipientId: string, kind: ChatReceiptKind): Promise<ChatReceipt | null> {
    // Hold the event lock through the receipt write so access cannot change during acknowledgment.
    return this.prisma.$transaction(async tx => {
      const event = await lockChatEvent(tx, eventId);
      if (!event) return null;

      // Serialize receipts for this message so the last recipient sees all earlier acknowledgments.
      const [lockedMessage] = await tx.$queryRaw<{ id: string; senderId: string }[]>`
        SELECT "id", "senderId" FROM "EventChatMessage"
        WHERE "id" = ${messageId}::uuid AND "eventId" = ${event.id}::uuid
        FOR NO KEY UPDATE`;
      if (!lockedMessage) return null;

      const where = {
        messageId_recipientId: { messageId: lockedMessage.id, recipientId },
        message: { eventId: event.id, event: visibleEventWhere(recipientId) },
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
      if (firstDelivery || firstRead) {
        await tx.eventChatMessageRecipient.update({
          where,
          data: { ...(firstDelivery && { deliveredAt }), ...(firstRead && { readAt }) },
          select: { messageId: true },
        });
      }

      const completedMessage = firstDelivery
        ? await tx.eventChatMessage.findUnique({
          where: {
            id: lockedMessage.id,
            event: visibleEventWhere(lockedMessage.senderId),
            recipients: { none: { deliveredAt: null } },
          },
          select: { id: true, eventId: true, senderId: true },
        })
        : null;
      return { deliveredAt, readAt, completedMessage };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
  }
}
