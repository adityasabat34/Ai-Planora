import { ApiError, apiRequest } from "@/lib/api/client";
import { accountProfileSchema, type AccountProfile } from "../schemas/account-profile.schema";
import {
  setUsernameSchema,
  usernameAvailabilitySchema,
  type SetUsernameInput,
  type UsernameAvailability,
} from "../schemas/username.schema";

export async function getCurrentUser(signal?: AbortSignal): Promise<AccountProfile | null> {
  try {
    const response = await apiRequest<AccountProfile>("/users/me", {
      method: "GET",
      signal,
    });

    return accountProfileSchema.parse(response);
  } catch (error) {
    // A final 401 means there is no usable signed-in account.
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

export async function getUsernameAvailability(username: string, signal?: AbortSignal) {
  const params = setUsernameSchema.parse({ username });
  const response = await apiRequest<UsernameAvailability>("/users/username-availability", {
    method: "GET",
    params,
    signal,
  });
  const result = usernameAvailabilitySchema.parse(response);
  if (result.username !== params.username) throw new Error("Unexpected username in availability response");
  return result;
}

export async function setUsername(input: SetUsernameInput): Promise<AccountProfile> {
  const data = setUsernameSchema.parse(input);
  const response = await apiRequest<AccountProfile>("/users/me/username", { method: "PUT", data });
  const profile = accountProfileSchema.parse(response);
  if (profile.username !== data.username || profile.onboardingRequired) {
    throw new Error("Username setup was not confirmed");
  }
  return profile;
}
