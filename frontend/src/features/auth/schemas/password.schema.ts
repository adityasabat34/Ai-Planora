import { z } from "zod";

export const passwordSchema = z.string().refine(
  (password) => new TextEncoder().encode(password).length <= 72,
  "Password must be 72 bytes or fewer",
);
