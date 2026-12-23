import { z } from "zod";

export const emailSchema = z.string()
  .trim()
  .toLowerCase()
  .max(254, "Email must be 254 characters or fewer")
  .pipe(z.email({ pattern: z.regexes.unicodeEmail, error: "Enter a valid email address" }));
