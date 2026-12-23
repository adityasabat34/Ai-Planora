import { z } from "zod";

export const accountProfileSchema = z.object({
  id: z.string(),
  fullName: z.string(),
  email: z.string(),
  username: z.string().nullable(),
  emailVerified: z.boolean(),
  onboardingRequired: z.boolean(),
});

export type AccountProfile = z.infer<typeof accountProfileSchema>;
