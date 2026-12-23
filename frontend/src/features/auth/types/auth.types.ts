import type { AccountProfile } from "@/features/account/schemas/account-profile.schema";

export type AuthSessionResponse = AccountProfile & {
  token: string;
};

export type LoginResponse = AuthSessionResponse;
