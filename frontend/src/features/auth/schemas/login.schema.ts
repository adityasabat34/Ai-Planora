import { z } from "zod";
import { emailSchema } from "./email.schema";
import { passwordSchema } from "./password.schema";

export const loginSchema = z.strictObject({
  email: emailSchema,
  password: passwordSchema.min(1, "Enter your password"),
});

export type LoginCredentials = z.infer<typeof loginSchema>;
