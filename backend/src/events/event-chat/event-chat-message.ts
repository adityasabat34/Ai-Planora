import type { Prisma } from '../../generated/prisma/client.js';

export const messageSelect = {
  id: true,
  eventId: true,
  text: true,
  createdAt: true,
  sender: { select: { id: true, fullName: true, username: true } },
} satisfies Prisma.EventChatMessageSelect;

export type SavedChatMessage = Prisma.EventChatMessageGetPayload<{ select: typeof messageSelect }>;
