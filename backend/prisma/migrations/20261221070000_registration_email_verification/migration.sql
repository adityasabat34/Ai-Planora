DROP INDEX "EventInvitation_inviteeEmail_verificationCodeDigest_key";

ALTER TABLE "EventInvitation"
DROP COLUMN "verificationCodeId",
DROP COLUMN "verificationCodeDigest",
DROP COLUMN "verificationCodeExpiresAt",
DROP COLUMN "verificationCodeConsumedAt",
DROP COLUMN "verificationCodeFailedAttempts";

CREATE TABLE "EmailVerification" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "codeDigest" CHAR(64) NOT NULL,
    "issuedAt" TIMESTAMPTZ NOT NULL,
    "expiresAt" TIMESTAMPTZ NOT NULL,
    "failedAttempts" INTEGER NOT NULL DEFAULT 0,
    "consumedAt" TIMESTAMPTZ,
    CONSTRAINT "EmailVerification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "EmailVerification_email_key" ON "EmailVerification"("email");
CREATE INDEX "EmailVerification_expiresAt_idx" ON "EmailVerification"("expiresAt");

CREATE TABLE "EmailVerificationBudget" (
    "key" CHAR(64) NOT NULL,
    "expiresAt" TIMESTAMPTZ NOT NULL,
    "requests" INTEGER NOT NULL,
    CONSTRAINT "EmailVerificationBudget_pkey" PRIMARY KEY ("key")
);

CREATE INDEX "EmailVerificationBudget_expiresAt_idx" ON "EmailVerificationBudget"("expiresAt");
