import { z } from "zod";
import { emailSchema } from "./email.schema";

export const requestEmailVerificationSchema = z.strictObject({
  email: emailSchema,
});

export const verificationCodeSchema = z.string().regex(/^\d{6}$/, "Enter the six-digit verification code");

export const confirmEmailVerificationSchema = z.strictObject({
  code: verificationCodeSchema,
});

export const emailVerificationResponseSchema = z.object({
  expiresAt: z.iso.datetime(),
});

export type EmailVerificationRequest = z.infer<typeof requestEmailVerificationSchema>;
export type EmailVerificationConfirmation = z.infer<typeof confirmEmailVerificationSchema>;
export type EmailVerificationResponse = z.infer<typeof emailVerificationResponseSchema>;
