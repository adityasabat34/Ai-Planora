import { z } from "zod";
import { emailSchema } from "./email.schema";
import { verificationCodeSchema } from "./email-verification.schema";
import { passwordSchema } from "./password.schema";

function hasCharacterLength(value: string, min: number, max: number): boolean {
  // Match the backend's class-validator length rules for Unicode characters
  // and variation selectors (for example, emoji presentation sequences).
  const variationSequences = value.match(/[^\uFE0F\uFE0E][\uFE0F\uFE0E]/g)?.length ?? 0;
  const length = Array.from(value).length - variationSequences;
  return length >= min && length <= max;
}

export const registerSchema = z.strictObject({
  fullName: z.string().trim().refine(
    (name) => hasCharacterLength(name, 1, 100),
    "Full name must be between 1 and 100 characters",
  ),
  email: emailSchema,
  password: passwordSchema.refine(
    (password) => hasCharacterLength(password, 7, 50),
    "Password must be between 7 and 50 characters",
  ),
  code: verificationCodeSchema,
});

export type RegisterInput = z.infer<typeof registerSchema>;

export const registrationDetailsSchema = registerSchema.omit({ code: true });
export type RegistrationDetails = z.infer<typeof registrationDetailsSchema>;
