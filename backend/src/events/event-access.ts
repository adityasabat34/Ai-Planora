import type { Prisma } from '../generated/prisma/client.js';

export function visibleEventWhere(viewerId: string) {
  return {
    OR: [{ ownerId: viewerId }, { members: { some: { userId: viewerId } } }],
    deletedAt: null,
  } satisfies Prisma.EventWhereInput;
}

export function visibleGroupEventWhere(eventId: string, viewerId: string): Prisma.EventWhereUniqueInput {
  return {
    id: eventId,
    ...visibleEventWhere(viewerId),
    AND: [{
      OR: [
        { invitations: { some: {} } },
        { members: { some: {} } },
        { chatMessages: { some: {} } },
      ],
    }],
  };
}

export async function lockChatEvent(tx: Prisma.TransactionClient, eventId: string) {
  // Take a shared lock on the same event row used by schedule and membership writers.
  const [event] = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Event"
    WHERE "id" = ${eventId}::uuid AND "deletedAt" IS NULL
    FOR SHARE`;
  return event;
}
