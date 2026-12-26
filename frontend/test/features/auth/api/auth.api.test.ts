import MockAdapter from "axios-mock-adapter";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { confirmEmailVerification, login, register, requestEmailVerification } from "@/features/auth/api/auth.api";
import { apiClient } from "@/lib/api/client";

const profile = {
  id: "user-1",
  fullName: "Test User",
  email: "adi@example.com",
  username: null,
  emailVerified: true,
  onboardingRequired: true,
};

let mock: MockAdapter;

beforeEach(() => {
  mock = new MockAdapter(apiClient);
});

afterEach(() => mock.restore());

describe("login", () => {
  it("sends the normalized JSON credentials to NestJS and returns the public account", async () => {
    mock.onPost("/auth/login").reply(200, { ...profile, token: "access-token" });

    await expect(login({ email: "  ADI@example.com ", password: "  secret  " })).resolves.toEqual(profile);
    expect(mock.history.post[0]).toMatchObject({
      url: "/auth/login",
      headers: { "Content-Type": "application/json" },
      data: JSON.stringify({ email: "adi@example.com", password: "  secret  " }),
      withCredentials: true,
    });
  });

  it("preserves the backend's sign-in failure", async () => {
    mock.onPost("/auth/login").reply(401, { message: "Continue with Google to sign in" });

    await expect(login({ email: profile.email, password: "secret" })).rejects.toMatchObject({
      name: "ApiError",
      status: 401,
      message: "Continue with Google to sign in",
    });
  });

  it("validates credentials before making a request", async () => {
    await expect(login({ email: "bad-email", password: "" })).rejects.toMatchObject({ name: "ZodError" });
    expect(mock.history).toHaveLength(0);
  });

  it("rejects a malformed login response", async () => {
    mock.onPost("/auth/login").reply(200, { token: "access-token" });

    await expect(login({ email: profile.email, password: "secret" })).rejects.toMatchObject({ name: "ZodError" });
  });
});

describe("requestEmailVerification", () => {
  const expiresAt = "2030-01-01T12:15:00.000Z";

  it("sends the normalized email and returns the server's expiry time", async () => {
    mock.onPost("/auth/email-verifications").reply(202, { expiresAt });

    await expect(requestEmailVerification({ email: "  ADI@EXAMPLE.COM " })).resolves.toEqual({ expiresAt });
    expect(mock.history.post[0]).toMatchObject({
      url: "/auth/email-verifications",
      data: JSON.stringify({ email: "adi@example.com" }),
      headers: { "Content-Type": "application/json" },
      withCredentials: true,
    });
  });

  it("rejects an invalid email without sending a request", async () => {
    await expect(requestEmailVerification({ email: "invalid" })).rejects.toMatchObject({ name: "ZodError" });
    expect(mock.history).toHaveLength(0);
  });

  it("rejects an invalid expiry response", async () => {
    mock.onPost("/auth/email-verifications").reply(202, { expiresAt: "tomorrow" });

    await expect(requestEmailVerification({ email: profile.email })).rejects.toMatchObject({ name: "ZodError" });
  });
});

describe("confirmEmailVerification", () => {
  it("sends a six-digit code as a string and returns the public profile", async () => {
    mock.onPost("/auth/email-verifications/confirm").reply(200, { ...profile, token: "new-access-token" });

    await expect(confirmEmailVerification({ code: "012345" })).resolves.toEqual(profile);
    expect(mock.history.post[0]).toMatchObject({
      url: "/auth/email-verifications/confirm",
      data: JSON.stringify({ code: "012345" }),
      headers: { "Content-Type": "application/json" },
      withCredentials: true,
    });
  });

  it("rejects an invalid code format without sending a request", async () => {
    await expect(confirmEmailVerification({ code: "12345" })).rejects.toMatchObject({ name: "ZodError" });
    expect(mock.history).toHaveLength(0);
  });
});

describe("register", () => {
  const input = {
    fullName: "  Test User  ",
    email: "  ADI@EXAMPLE.COM ",
    password: "  password  ",
    code: "012345",
  };

  it("posts the validated registration fields and returns the public profile", async () => {
    mock.onPost("/auth/register").reply(201, { ...profile, token: "access-token" });

    await expect(register(input)).resolves.toEqual(profile);
    expect(mock.history.post[0]).toMatchObject({
      url: "/auth/register",
      data: JSON.stringify({ ...input, fullName: "Test User", email: profile.email }),
      headers: { "Content-Type": "application/json" },
      withCredentials: true,
    });
  });

  it("rejects invalid registration data before making a request", async () => {
    await expect(register({ ...input, code: "12345" })).rejects.toMatchObject({ name: "ZodError" });
    expect(mock.history).toHaveLength(0);
  });

  it("rejects a malformed registration response", async () => {
    mock.onPost("/auth/register").reply(201, { token: "access-token" });

    await expect(register(input)).rejects.toMatchObject({ name: "ZodError" });
  });
});
