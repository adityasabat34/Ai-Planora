import type { AccountUser } from '../auth/auth.types.js';

export function toUserProfile({ id, fullName, email, username, emailVerifiedAt }: AccountUser) {
    return { id, fullName, email, username, emailVerified: !!emailVerifiedAt, onboardingRequired: username === null };
}
