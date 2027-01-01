import { accountProfileSchema, type AccountProfile } from "@/features/account/schemas/account-profile.schema";
import { apiRequest } from "@/lib/api/client";
import { loginSchema, type LoginCredentials } from "../schemas/login.schema";
import { registerSchema, type RegisterInput } from "../schemas/register.schema";
import {
  confirmEmailVerificationSchema,
  emailVerificationResponseSchema,
  requestEmailVerificationSchema,
  type EmailVerificationConfirmation,
  type EmailVerificationRequest,
  type EmailVerificationResponse,
} from "../schemas/email-verification.schema";
import type { AuthSessionResponse, LoginResponse } from "../types/auth.types";

export { refreshSession } from "@/lib/api/client";

export async function login(credentials: LoginCredentials): Promise<AccountProfile> {
  const payload = loginSchema.parse(credentials);

  const response = await apiRequest<LoginResponse>("/auth/login", {
    method: "POST",
    data: payload,
  });

  // Only the public profile belongs in application state. NestJS sets the session cookies.
  return accountProfileSchema.parse(response);
}

export async function requestEmailVerification(
  input: EmailVerificationRequest,
): Promise<EmailVerificationResponse> {
  const payload = requestEmailVerificationSchema.parse(input);

  const response = await apiRequest<EmailVerificationResponse>("/auth/email-verifications", {
    method: "POST",
    data: payload,
  });

  return emailVerificationResponseSchema.parse(response);
}

export async function confirmEmailVerification(
  input: EmailVerificationConfirmation,
): Promise<AccountProfile> {
  const payload = confirmEmailVerificationSchema.parse(input);

  const response = await apiRequest<AuthSessionResponse>("/auth/email-verifications/confirm", {
    method: "POST",
    data: payload,
  });

  return accountProfileSchema.parse(response);
}

export async function register(input: RegisterInput): Promise<AccountProfile> {
  const payload = registerSchema.parse(input);

  const response = await apiRequest<AuthSessionResponse>("/auth/register", {
    method: "POST",
    data: payload,
  });

  return accountProfileSchema.parse(response);
}

export async function logout(): Promise<void> {
  await apiRequest<void>("/auth/logout", { method: "POST" });
}
