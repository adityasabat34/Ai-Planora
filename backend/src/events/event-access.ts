import type { Prisma } from '../generated/prisma/client.js';

export function visibleEventWhere(viewerId: string) {
  return {
    OR: [{ ownerId: viewerId }, { members: { some: { userId: viewerId, user: { emailVerifiedAt: { not: null } } } } }],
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
        { notices: { some: {} } },
      ],
    }],
  };
}

export const eventChatParticipantsSelect = {
  ownerId: true,
  members: { where: { user: { emailVerifiedAt: { not: null } } }, select: { userId: true } },
} satisfies Prisma.EventSelect;

export function eventChatParticipantIds(
  { ownerId, members }: Prisma.EventGetPayload<{ select: typeof eventChatParticipantsSelect }>,
) {
  return new Set([ownerId, ...members.map(({ userId }) => userId)]);
}

export async function lockActiveEvent(tx: Prisma.TransactionClient, eventId: string) {
  // Take a shared lock on the same event row used by schedule and membership writers.
  const [event] = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Event"
    WHERE "id" = ${eventId}::uuid AND "deletedAt" IS NULL
    FOR SHARE`;
  return event;
}
