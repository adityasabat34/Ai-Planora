import { z } from "zod";
import { emailSchema } from "./email.schema";

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: z.string()
    .min(1, "Enter your password")
    .refine(
      (password) => new TextEncoder().encode(password).length <= 72,
      "Password must be 72 bytes or fewer",
    ),
});

export type LoginCredentials = z.infer<typeof loginSchema>;
