import type { Event, Prisma } from '../../generated/prisma/client.js';

export async function lockAlertEvent(tx: Prisma.TransactionClient, eventId: string) {
  // Prisma cannot lock a row on read. Use the same event-first lock as schedule and membership changes.
  // Explicit UTC keeps PostgreSQL's session time zone from changing the start instant returned by the adapter.
  const [event] = await tx.$queryRaw<Pick<Event, 'id' | 'ownerId' | 'title' | 'startTime' | 'scheduleVersion'>[]>`
    SELECT "id", "ownerId", "title", "startTime" AT TIME ZONE 'UTC' AS "startTime", "scheduleVersion"
    FROM "Event" WHERE "id" = ${eventId}::uuid AND "deletedAt" IS NULL
    FOR NO KEY UPDATE`;
  return event;
}

export async function hasEventAlertAccess(tx: Prisma.TransactionClient, event: Pick<Event, 'id' | 'ownerId'>, userId: string) {
  if (event.ownerId === userId) return true;
  return Boolean(await tx.eventMember.findUnique({
    where: { eventId_userId: { eventId: event.id, userId }, user: { emailVerifiedAt: { not: null } } }, select: { userId: true },
  }));
}

export function eventAlertDueTime(startTime: Date, offsetMinutes: number) {
  return startTime.getTime() - offsetMinutes * 60_000;
}
