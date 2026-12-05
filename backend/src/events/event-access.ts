import type { Prisma } from '../generated/prisma/client.js';

export function visibleEventWhere(viewerId: string) {
  return {
    OR: [{ ownerId: viewerId }, { members: { some: { userId: viewerId } } }],
    deletedAt: null,
  } satisfies Prisma.EventWhereInput;
}
