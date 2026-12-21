export const emailVerifiedAt = new Date('2025-01-01T00:00:00Z');

export const verifiedAuthRepository = {
  findEmailVerificationForUser: async () => ({ emailVerifiedAt }),
};

export function verifiedEmailClaims(sub: string) {
  return { sub, emailVerifiedAt: emailVerifiedAt.getTime() };
}
