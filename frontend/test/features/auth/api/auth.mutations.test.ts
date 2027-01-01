import { MutationObserver, QueryClient } from "@tanstack/react-query";
import MockAdapter from "axios-mock-adapter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentUserQueryKey } from "@/features/account/api/account.keys";
import { currentUserQueryOptions } from "@/features/account/api/account.queries";
import { refreshSession } from "@/features/auth/api/auth.api";
import {
  confirmEmailVerificationMutationOptions,
  loginMutationOptions,
  logoutMutationOptions,
  registerMutationOptions,
  requestEmailVerificationMutationOptions,
} from "@/features/auth/api/auth.mutations";
import { apiClient } from "@/lib/api/client";

const profile = {
  id: "user-2",
  fullName: "Test User",
  email: "adi@example.com",
  username: null,
  emailVerified: true,
  onboardingRequired: true,
};
const credentials = { email: profile.email, password: "example-password" };

let queryClient: QueryClient;
let mock: MockAdapter;

beforeEach(() => {
  queryClient = new QueryClient();
  mock = new MockAdapter(apiClient);
});

afterEach(() => {
  queryClient.clear();
  mock.restore();
});

describe("login mutation", () => {
  it("clears the old account's cached data and seeds the current account query", async () => {
    queryClient.setQueryData(["events"], [{ id: "other-account-event" }]);
    queryClient.setQueryData(currentUserQueryKey, { ...profile, id: "user-1" });
    mock.onPost("/auth/login").reply(200, { ...profile, token: "access-token" });

    const observer = new MutationObserver(queryClient, loginMutationOptions(queryClient));

    await expect(observer.mutate(credentials)).resolves.toEqual(profile);
    expect(observer.getCurrentResult().isSuccess).toBe(true);
    expect(queryClient.getQueryData(currentUserQueryKey)).toEqual(profile);
    expect(queryClient.getQueryData(["events"])).toBeUndefined();
  });

  it("exposes an authentication failure without retrying or caching a new account", async () => {
    mock.onPost("/auth/login").reply(401, { message: "Invalid email or password" });

    const observer = new MutationObserver(queryClient, loginMutationOptions(queryClient));

    await expect(observer.mutate(credentials)).rejects.toMatchObject({ status: 401 });
    expect(observer.getCurrentResult().isError).toBe(true);
    expect(mock.history.post).toHaveLength(1);
    expect(queryClient.getQueryData(currentUserQueryKey)).toBeUndefined();
  });

  it("serializes simultaneous login mutations so the latest successful account owns the cache", async () => {
    const nextProfile = { ...profile, id: "user-3", email: "other@example.com" };
    let resolveFirst!: (response: [number, object]) => void;
    const firstResponse = new Promise<[number, object]>((resolve) => { resolveFirst = resolve; });
    mock.onPost("/auth/login").replyOnce(() => firstResponse);
    mock.onPost("/auth/login").replyOnce(200, { ...nextProfile, token: "next-token" });

    const first = new MutationObserver(queryClient, loginMutationOptions(queryClient));
    const second = new MutationObserver(queryClient, loginMutationOptions(queryClient));
    const firstLogin = first.mutate(credentials);
    const secondLogin = second.mutate({ email: nextProfile.email, password: "another-password" });

    await vi.waitFor(() => expect(mock.history.post).toHaveLength(1));
    expect(second.getCurrentResult().isPaused).toBe(true);
    resolveFirst([200, { ...profile, token: "first-token" }]);

    await Promise.all([firstLogin, secondLogin]);
    expect(mock.history.post).toHaveLength(2);
    expect(queryClient.getQueryData(currentUserQueryKey)).toEqual(nextProfile);
  });
});

describe("request email verification mutation", () => {
  it("returns the expiry time without changing the signed-in account", async () => {
    const expiresAt = "2030-01-01T12:15:00.000Z";
    queryClient.setQueryData(currentUserQueryKey, profile);
    mock.onPost("/auth/email-verifications").reply(202, { expiresAt });
    const observer = new MutationObserver(queryClient, requestEmailVerificationMutationOptions());

    await expect(observer.mutate({ email: profile.email })).resolves.toEqual({ expiresAt });
    expect(observer.getCurrentResult().isSuccess).toBe(true);
    expect(queryClient.getQueryData(currentUserQueryKey)).toEqual(profile);
  });

  it.each([
    [429, "Too many email verification requests. Try again later"],
    [503, "Could not send verification email. Try again in a minute"],
  ])("exposes a %i response without resending the email", async (status, message) => {
    mock.onPost("/auth/email-verifications").reply(status, { message });
    const observer = new MutationObserver(queryClient, requestEmailVerificationMutationOptions());

    await expect(observer.mutate({ email: profile.email })).rejects.toMatchObject({ status, message });
    expect(observer.getCurrentResult().isError).toBe(true);
    expect(mock.history.post).toHaveLength(1);
  });
});

describe("confirm email verification mutation", () => {
  const unverifiedProfile = { ...profile, emailVerified: false };
  const input = { code: "012345" };

  it("updates the current account and removes cached data from the previous session", async () => {
    queryClient.setQueryData(currentUserQueryKey, unverifiedProfile);
    queryClient.setQueryData(["invitations"], []);
    mock.onPost("/auth/email-verifications/confirm").reply(200, { ...profile, token: "new-access-token" });
    const observer = new MutationObserver(queryClient, confirmEmailVerificationMutationOptions(queryClient));

    await expect(observer.mutate(input)).resolves.toEqual(profile);
    expect(queryClient.getQueryData(currentUserQueryKey)).toEqual(profile);
    expect(queryClient.getQueryData(["invitations"])).toBeUndefined();
  });

  it.each([
    [401, "Invalid or expired email verification code"],
    [409, "Email is already verified"],
    [429, "Too many email verification requests. Try again later"],
  ])("keeps the current profile and exposes a %i response without retrying", async (status, message) => {
    queryClient.setQueryData(currentUserQueryKey, unverifiedProfile);
    mock.onPost("/auth/email-verifications/confirm").reply(status, { message });
    const observer = new MutationObserver(queryClient, confirmEmailVerificationMutationOptions(queryClient));

    await expect(observer.mutate(input)).rejects.toMatchObject({ status, message });
    expect(observer.getCurrentResult().isError).toBe(true);
    expect(mock.history.post).toHaveLength(1);
    expect(queryClient.getQueryData(currentUserQueryKey)).toEqual(unverifiedProfile);
  });

  it("serializes session-changing confirmation and login mutations", async () => {
    const nextProfile = { ...profile, id: "user-3", email: "other@example.com" };
    let resolveConfirmation!: (response: [number, object]) => void;
    const confirmationResponse = new Promise<[number, object]>((resolve) => {
      resolveConfirmation = resolve;
    });
    mock.onPost("/auth/email-verifications/confirm").reply(() => confirmationResponse);
    mock.onPost("/auth/login").reply(200, { ...nextProfile, token: "next-token" });
    queryClient.setQueryData(currentUserQueryKey, unverifiedProfile);

    const confirmation = new MutationObserver(queryClient, confirmEmailVerificationMutationOptions(queryClient));
    const login = new MutationObserver(queryClient, loginMutationOptions(queryClient));
    const pendingConfirmation = confirmation.mutate(input);
    const pendingLogin = login.mutate({ email: nextProfile.email, password: credentials.password });

    await vi.waitFor(() => expect(mock.history.post).toHaveLength(1));
    expect(login.getCurrentResult().isPaused).toBe(true);
    resolveConfirmation([200, { ...profile, token: "verified-token" }]);

    await Promise.all([pendingConfirmation, pendingLogin]);
    expect(mock.history.post).toHaveLength(2);
    expect(queryClient.getQueryData(currentUserQueryKey)).toEqual(nextProfile);
  });
});

describe("register mutation", () => {
  const input = { ...credentials, fullName: profile.fullName, code: "012345" };

  it("caches the new account and removes the previous account's cached data", async () => {
    queryClient.setQueryData(currentUserQueryKey, { ...profile, id: "old-user" });
    queryClient.setQueryData(["events"], [{ id: "old-event" }]);
    mock.onPost("/auth/register").reply(201, { ...profile, token: "access-token" });
    const observer = new MutationObserver(queryClient, registerMutationOptions(queryClient));

    await expect(observer.mutate(input)).resolves.toEqual(profile);
    expect(observer.getCurrentResult().isSuccess).toBe(true);
    expect(queryClient.getQueryData(currentUserQueryKey)).toEqual(profile);
    expect(queryClient.getQueryData(["events"])).toBeUndefined();
  });

  it.each([
    [401, "Invalid or expired email verification code"],
    [409, "Email is already in use"],
    [409, "This email uses Google sign-in. Continue with Google"],
    [429, "Too many email verification requests. Try again later"],
  ])("exposes a %i response without retrying or changing the current account", async (status, message) => {
    const oldProfile = { ...profile, id: "old-user" };
    queryClient.setQueryData(currentUserQueryKey, oldProfile);
    mock.onPost("/auth/register").reply(status, { message });
    const observer = new MutationObserver(queryClient, registerMutationOptions(queryClient));

    await expect(observer.mutate(input)).rejects.toMatchObject({ status, message });
    expect(observer.getCurrentResult().isError).toBe(true);
    expect(mock.history.post).toHaveLength(1);
    expect(queryClient.getQueryData(currentUserQueryKey)).toEqual(oldProfile);
  });

  it("serializes registration with login so the latest account owns the cache", async () => {
    const nextProfile = { ...profile, id: "user-3", email: "other@example.com" };
    let resolveRegistration!: (response: [number, object]) => void;
    const registrationResponse = new Promise<[number, object]>((resolve) => {
      resolveRegistration = resolve;
    });
    mock.onPost("/auth/register").reply(() => registrationResponse);
    mock.onPost("/auth/login").reply(200, { ...nextProfile, token: "next-token" });

    const registration = new MutationObserver(queryClient, registerMutationOptions(queryClient));
    const login = new MutationObserver(queryClient, loginMutationOptions(queryClient));
    const pendingRegistration = registration.mutate(input);
    const pendingLogin = login.mutate({ email: nextProfile.email, password: credentials.password });

    await vi.waitFor(() => expect(mock.history.post).toHaveLength(1));
    expect(login.getCurrentResult().isPaused).toBe(true);
    resolveRegistration([201, { ...profile, token: "registration-token" }]);

    await Promise.all([pendingRegistration, pendingLogin]);
    expect(mock.history.post).toHaveLength(2);
    expect(queryClient.getQueryData(currentUserQueryKey)).toEqual(nextProfile);
  });
});

describe("logout mutation", () => {
  it("clears the profile and account data after a successful logout", async () => {
    queryClient.setQueryData(currentUserQueryKey, profile);
    queryClient.setQueryData(["events"], [{ id: "old-event" }]);
    mock.onPost("/auth/logout").reply(204);
    const observer = new MutationObserver(queryClient, logoutMutationOptions(queryClient));

    await expect(observer.mutate()).resolves.toBeUndefined();
    expect(observer.getCurrentResult().isSuccess).toBe(true);
    expect(mock.history.post[0]).toMatchObject({ url: "/auth/logout", withCredentials: true });
    expect(mock.history.post[0].data).toBeUndefined();
    expect(queryClient.getQueryData(currentUserQueryKey)).toBeNull();
    expect(queryClient.getQueryData(["events"])).toBeUndefined();
  });

  it("keeps the session on failure and lets the user retry explicitly", async () => {
    queryClient.setQueryData(currentUserQueryKey, profile);
    queryClient.setQueryData(["events"], [{ id: "event-1" }]);
    mock.onPost("/auth/logout").replyOnce(500, { message: "Internal server error" });
    mock.onPost("/auth/logout").replyOnce(204);
    const observer = new MutationObserver(queryClient, logoutMutationOptions(queryClient));

    await expect(observer.mutate()).rejects.toMatchObject({ status: 500, message: "Internal server error" });
    expect(observer.getCurrentResult().isError).toBe(true);
    expect(mock.history.post).toHaveLength(1);
    expect(queryClient.getQueryData(currentUserQueryKey)).toEqual(profile);
    expect(queryClient.getQueryData(["events"])).toEqual([{ id: "event-1" }]);

    await observer.mutate();
    expect(queryClient.getQueryData(currentUserQueryKey)).toBeNull();
    expect(queryClient.getQueryData(["events"])).toBeUndefined();
  });

  it("cancels an outstanding profile request so it cannot restore the logged-out account", async () => {
    let resolveProfile!: (response: [number, object]) => void;
    const pendingProfile = new Promise<[number, object]>((resolve) => { resolveProfile = resolve; });
    mock.onGet("/api/users/me").reply(() => pendingProfile);
    mock.onPost("/auth/logout").reply(204);
    const observer = new MutationObserver(queryClient, logoutMutationOptions(queryClient));

    const pending = queryClient.fetchQuery(currentUserQueryOptions());
    const cancelled = expect(pending).rejects.toThrow("CancelledError");
    await vi.waitFor(() => expect(mock.history.get).toHaveLength(1));
    await observer.mutate();
    await cancelled;
    expect(mock.history.get[0].signal?.aborted).toBe(true);
    resolveProfile([200, profile]);
    await pendingProfile;
    expect(queryClient.getQueryData(currentUserQueryKey)).toBeNull();
  });

  it("orders refresh, logout and a new login so the latest session owns the cache", async () => {
    let resolveRefresh!: (response: [number, object]) => void;
    const pendingRefresh = new Promise<[number, object]>((resolve) => { resolveRefresh = resolve; });
    mock.onPost("/auth/refresh").reply(() => pendingRefresh);
    mock.onPost("/auth/logout").reply(204);
    mock.onPost("/auth/login").reply(200, { ...profile, token: "new-session" });
    const logout = new MutationObserver(queryClient, logoutMutationOptions(queryClient));
    const login = new MutationObserver(queryClient, loginMutationOptions(queryClient));

    const refreshing = refreshSession();
    await vi.waitFor(() => expect(mock.history.post).toHaveLength(1));
    const signingOut = logout.mutate();
    const signingIn = login.mutate(credentials);
    await vi.waitFor(() => expect(login.getCurrentResult().isPaused).toBe(true));
    expect(mock.history.post).toHaveLength(1);
    resolveRefresh([200, { token: "old-session" }]);

    await Promise.all([refreshing, signingOut, signingIn]);
    expect(mock.history.post.map(({ url }) => url)).toEqual(["/auth/refresh", "/auth/logout", "/auth/login"]);
    expect(queryClient.getQueryData(currentUserQueryKey)).toEqual(profile);
  });
});
