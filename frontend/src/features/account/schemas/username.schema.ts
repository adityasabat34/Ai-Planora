import { z } from "zod";

export const usernameSchema = z.string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_]{3,30}$/, "Use 3–30 letters, numbers, or underscores.");

export const setUsernameSchema = z.strictObject({ username: usernameSchema });
export const usernameAvailabilitySchema = z.object({
  username: usernameSchema,
  available: z.boolean(),
});

export type SetUsernameInput = z.infer<typeof setUsernameSchema>;
export type UsernameAvailability = z.infer<typeof usernameAvailabilitySchema>;
