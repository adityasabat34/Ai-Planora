import type { Prisma } from '../../generated/prisma/client.js';

export const chatParticipantSelect = { id: true, fullName: true, username: true } satisfies Prisma.UserSelect;

export const messageSelect = {
  id: true,
  eventId: true,
  text: true,
  createdAt: true,
  sender: { select: chatParticipantSelect },
} satisfies Prisma.EventChatMessageSelect;

export type SavedChatMessage = Prisma.EventChatMessageGetPayload<{ select: typeof messageSelect }>;

export type MessageDeliveryStatus = 'PENDING' | 'DELIVERED';
export type ChatMessageResponse = SavedChatMessage & { deliveryStatus?: MessageDeliveryStatus };

export function messageDeliveryStatus(hasPendingRecipients: boolean): MessageDeliveryStatus {
  return hasPendingRecipients ? 'PENDING' : 'DELIVERED';
}

export function messageSelectForViewer(viewerId: string) {
  return {
    ...messageSelect,
    recipients: {
      where: { deliveredAt: null, message: { senderId: viewerId } },
      select: { recipientId: true },
      take: 1,
    },
  } satisfies Prisma.EventChatMessageSelect;
}

export function messageForViewer(
  { recipients, ...message }: Prisma.EventChatMessageGetPayload<{ select: ReturnType<typeof messageSelectForViewer> }>,
  viewerId: string,
): ChatMessageResponse {
  if (message.sender.id === viewerId.toLowerCase()) {
    return { ...message, deliveryStatus: messageDeliveryStatus(recipients.length > 0) };
  }
  return message;
}
