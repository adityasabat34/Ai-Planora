import { isUUID } from 'class-validator';
import type { Prisma } from '../generated/prisma/client.js';

export function getInvitationIdFromPayload(payload: Prisma.JsonValue): string | null {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const { invitationId } = payload;
  return typeof invitationId === 'string' && isUUID(invitationId) ? invitationId : null;
}
