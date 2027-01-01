import type { AccountProfile } from "@/features/account/schemas/account-profile.schema";

export function getPostLoginPath(profile: AccountProfile) {
  if (!profile.emailVerified) return "/verify-email";
  if (profile.onboardingRequired) return "/setup-username";
  return "/calendar";
}
