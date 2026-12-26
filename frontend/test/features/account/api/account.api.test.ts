import MockAdapter from "axios-mock-adapter";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getCurrentUser } from "@/features/account/api/account.api";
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

describe("getCurrentUser", () => {
  it("reads the public profile using the API proxy and cookie credentials", async () => {
    const signal = new AbortController().signal;
    mock.onGet("/api/users/me").reply(200, profile);

    await expect(getCurrentUser(signal)).resolves.toEqual(profile);
    expect(mock.history.get[0]).toMatchObject({ url: "/api/users/me", withCredentials: true });
    expect(mock.history.get[0].signal).toBe(signal);
  });

  it("returns null when the backend has no usable signed-in account", async () => {
    mock.onGet("/api/users/me").reply(401, { message: "Invalid or expired access token" });
    mock.onPost("/auth/refresh").reply(401, { message: "Invalid or expired refresh token" });

    await expect(getCurrentUser()).resolves.toBeNull();
    expect(mock.history.post).toHaveLength(1);
  });

  it("preserves server errors for the caller", async () => {
    mock.onGet("/api/users/me").reply(503, { message: "Service unavailable" });

    await expect(getCurrentUser()).rejects.toMatchObject({ status: 503, message: "Service unavailable" });
  });

  it("rejects a malformed account response", async () => {
    mock.onGet("/api/users/me").reply(200, { id: profile.id });

    await expect(getCurrentUser()).rejects.toMatchObject({ name: "ZodError" });
  });
});
