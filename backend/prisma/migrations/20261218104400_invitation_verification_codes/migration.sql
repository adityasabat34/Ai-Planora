-- Legacy accounts have no recorded proof of mailbox ownership.
ALTER TABLE "User"
ADD COLUMN "emailVerifiedAt" TIMESTAMPTZ,
ADD COLUMN "pendingEmail" TEXT;

ALTER TABLE "Session" ADD COLUMN "emailVerifiedAt" TIMESTAMPTZ;

ALTER TABLE "EventInvitation"
ADD COLUMN "verificationCodeId" UUID,
ADD COLUMN "verificationCodeDigest" CHAR(64),
ADD COLUMN "verificationCodeExpiresAt" TIMESTAMPTZ,
ADD COLUMN "verificationCodeConsumedAt" TIMESTAMPTZ,
ADD COLUMN "verificationCodeFailedAttempts" INTEGER NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX "EventInvitation_inviteeEmail_verificationCodeDigest_key"
ON "EventInvitation"("inviteeEmail", "verificationCodeDigest");
