import { ApiError, apiRequest } from "@/lib/api/client";
import { accountProfileSchema, type AccountProfile } from "../schemas/account-profile.schema";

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
