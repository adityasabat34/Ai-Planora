import type { Prisma } from '../../generated/prisma/client.js';

export const chatParticipantSelect = { id: true, fullName: true, username: true } satisfies Prisma.UserSelect;

export const chatAttachmentSelect = {
  id: true, fileName: true, contentType: true, sizeBytes: true, uploadedAt: true,
} satisfies Prisma.EventChatAttachmentSelect;

export type RegularChatAttachment = Prisma.EventChatAttachmentGetPayload<{ select: typeof chatAttachmentSelect }>;
export type NewChatAttachment = RegularChatAttachment & { objectKey: string };
type ViewOnceStatus = 'SENT' | 'AVAILABLE' | 'OPENED' | 'EXPIRED' | 'UNAVAILABLE';
type ViewOnceAttachment = { id: string; viewOnce: { expiresAt: Date; status: ViewOnceStatus } };
type ChatAttachment = (RegularChatAttachment & { viewOnce?: never }) | ViewOnceAttachment;

export const messageSelect = {
  id: true,
  eventId: true,
  text: true,
  createdAt: true,
  sender: { select: chatParticipantSelect },
} satisfies Prisma.EventChatMessageSelect;

export type SavedChatMessage = Prisma.EventChatMessageGetPayload<{ select: typeof messageSelect }> & {
  attachments?: ChatAttachment[];
};

export type MessageDeliveryStatus = 'PENDING' | 'DELIVERED';
export type ChatMessageResponse = SavedChatMessage & { deliveryStatus?: MessageDeliveryStatus };

export function chatMessageForSocket(
  { createdAt, attachments, ...message }: SavedChatMessage,
  audience: 'sender' | 'recipient',
) {
  return {
    ...message,
    createdAt: createdAt.toISOString(),
    ...(attachments?.length && {
      attachments: attachments.map(attachment => {
        if (!attachment.viewOnce) return { ...attachment, uploadedAt: attachment.uploadedAt.toISOString() };
        const { expiresAt, status } = attachment.viewOnce;
        return {
          id: attachment.id,
          viewOnce: {
            expiresAt: expiresAt.toISOString(),
            status: audience === 'recipient' && status === 'SENT' ? unopenedStatus(expiresAt) : status,
          },
        };
      }),
    }),
  };
}

export function messageDeliveryStatus(hasPendingRecipients: boolean): MessageDeliveryStatus {
  return hasPendingRecipients ? 'PENDING' : 'DELIVERED';
}

export function messageSelectForViewer(viewerId: string) {
  return {
    ...messageSelect,
    attachments: {
      orderBy: { id: 'asc' },
      select: {
        ...chatAttachmentSelect,
        viewOnce: {
          select: {
            expiresAt: true,
            openings: { where: { recipientId: viewerId }, select: { openedAt: true }, take: 1 },
          },
        },
      },
    },
    recipients: {
      // The sender needs one pending receipt. Everyone else needs their original recipient record.
      where: { OR: [{ recipientId: viewerId }, { deliveredAt: null, message: { senderId: viewerId } }] },
      select: { recipientId: true },
      take: 1,
    },
  } satisfies Prisma.EventChatMessageSelect;
}

export function messageForViewer(
  { recipients, attachments, ...message }: Prisma.EventChatMessageGetPayload<{ select: ReturnType<typeof messageSelectForViewer> }>,
  viewerId: string,
): ChatMessageResponse {
  const isSender = message.sender.id === viewerId.toLowerCase();
  return {
    ...message,
    ...(attachments.length > 0 && {
      attachments: attachments.map(({ viewOnce, ...attachment }): ChatAttachment => {
        if (!viewOnce) return attachment;
        const { expiresAt, openings } = viewOnce;
        let status: ViewOnceStatus;
        if (isSender) status = 'SENT';
        else if (recipients.length === 0) status = 'UNAVAILABLE';
        else if (openings.length > 0) status = 'OPENED';
        else status = unopenedStatus(expiresAt);
        return { id: attachment.id, viewOnce: { expiresAt, status } };
      }),
    }),
    ...(isSender && {
      deliveryStatus: messageDeliveryStatus(recipients.length > 0),
    }),
  };
}

function unopenedStatus(expiresAt: Date): ViewOnceStatus {
  return expiresAt.getTime() <= Date.now() ? 'EXPIRED' : 'AVAILABLE';
}
