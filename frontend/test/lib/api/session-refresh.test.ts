import { QueryClient } from "@tanstack/react-query";
import MockAdapter from "axios-mock-adapter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cacheSessionProfile } from "@/features/account/api/account.cache";
import { currentUserQueryKey } from "@/features/account/api/account.keys";
import { confirmEmailVerification, login, refreshSession } from "@/features/auth/api/auth.api";
import { apiClient, apiRequest, setSessionExpiredHandler } from "@/lib/api/client";

const expiredAccessToken = { message: "Invalid or expired access token" };
const expiredRefreshToken = { message: "Invalid or expired refresh token" };
const renewedToken = { token: "renewed-access-token" };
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

afterEach(() => {
  setSessionExpiredHandler(undefined);
  mock.restore();
});

describe("session refresh interceptor", () => {
  it("refreshes expired access and retries a protected request with its original body", async () => {
    const input = { title: "Lunch" };
    mock.onPost("/api/events").replyOnce(401, expiredAccessToken);
    mock.onPost("/auth/refresh").replyOnce(200, renewedToken);
    mock.onPost("/api/events").replyOnce(201, { id: "event-1" });

    await expect(apiRequest("/events", { method: "POST", data: input })).resolves.toEqual({ id: "event-1" });
    expect(mock.history.post.map(({ url }) => url)).toEqual(["/api/events", "/auth/refresh", "/api/events"]);
    expect(mock.history.post[1]).toMatchObject({ withCredentials: true });
    expect(mock.history.post[2].data).toBe(JSON.stringify(input));
  });

  it("shares one refresh across simultaneous 401 responses", async () => {
    let resolveRefresh!: (response: [number, object]) => void;
    const pendingRefresh = new Promise<[number, object]>((resolve) => { resolveRefresh = resolve; });
    mock.onGet("/api/users/me").replyOnce(401, expiredAccessToken);
    mock.onGet("/api/events").replyOnce(401, expiredAccessToken);
    mock.onPost("/auth/refresh").reply(() => pendingRefresh);
    mock.onGet("/api/users/me").replyOnce(200, profile);
    mock.onGet("/api/events").replyOnce(200, []);

    const account = apiRequest("/users/me");
    const events = apiRequest("/events");
    await vi.waitFor(() => expect(mock.history.post).toHaveLength(1));
    resolveRefresh([200, renewedToken]);

    await expect(Promise.all([account, events])).resolves.toEqual([profile, []]);
    expect(mock.history.post).toHaveLength(1);
  });

  it("reuses a completed refresh when a request receives its 401 later", async () => {
    let resolveLateRequest!: (response: [number, object]) => void;
    const lateResponse = new Promise<[number, object]>((resolve) => { resolveLateRequest = resolve; });
    mock.onGet("/api/events").replyOnce(() => lateResponse);
    mock.onGet("/api/users/me").replyOnce(401, expiredAccessToken);
    mock.onPost("/auth/refresh").replyOnce(200, renewedToken);
    mock.onGet("/api/users/me").replyOnce(200, profile);
    mock.onGet("/api/events").replyOnce(200, []);

    const events = apiRequest("/events");
    await vi.waitFor(() => expect(mock.history.get).toHaveLength(1));
    await expect(apiRequest("/users/me")).resolves.toEqual(profile);
    resolveLateRequest([401, expiredAccessToken]);

    await expect(events).resolves.toEqual([]);
    expect(mock.history.post).toHaveLength(1);
  });

  it("returns the final 401 and clears the cached session when the refresh cookie is invalid", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(currentUserQueryKey, profile);
    queryClient.setQueryData(["events"], [{ id: "old-event" }]);
    const expired = vi.fn(() => cacheSessionProfile(queryClient, null));
    setSessionExpiredHandler(expired);
    mock.onGet("/api/events").reply(401, expiredAccessToken);
    mock.onPost("/auth/refresh").reply(401, expiredRefreshToken);

    try {
      await expect(apiRequest("/events")).rejects.toMatchObject({ status: 401, message: expiredRefreshToken.message });
      expect(expired).toHaveBeenCalledOnce();
      expect(queryClient.getQueryData(currentUserQueryKey)).toBeNull();
      expect(queryClient.getQueryData(["events"])).toBeUndefined();
      expect(mock.history.get).toHaveLength(1);
      expect(mock.history.post).toHaveLength(1);
    } finally {
      queryClient.clear();
    }
  });

  it("exposes temporary refresh failures without clearing the session", async () => {
    const expired = vi.fn(async () => {});
    setSessionExpiredHandler(expired);
    mock.onGet("/api/users/me").reply(401, expiredAccessToken);
    mock.onPost("/auth/refresh").reply(503, { message: "Service unavailable" });

    await expect(apiRequest("/users/me")).rejects.toMatchObject({ status: 503, message: "Service unavailable" });
    expect(expired).not.toHaveBeenCalled();
    expect(mock.history.get).toHaveLength(1);
    expect(mock.history.post).toHaveLength(1);
  });

  it("retries a protected request only once if the renewed access token is rejected", async () => {
    const expired = vi.fn(async () => {});
    setSessionExpiredHandler(expired);
    mock.onGet("/api/users/me").reply(401, expiredAccessToken);
    mock.onPost("/auth/refresh").reply(200, renewedToken);

    await expect(apiRequest("/users/me")).rejects.toMatchObject(expiredAccessToken);
    expect(mock.history.get).toHaveLength(2);
    expect(mock.history.post).toHaveLength(1);
    expect(expired).toHaveBeenCalledOnce();
  });

  it.each([
    ["/auth/login", "Invalid email or password"],
    ["/auth/register", "Invalid or expired email verification code"],
    ["/auth/email-verifications/confirm", "Invalid or expired email verification code"],
    ["/auth/google/login", "Restart Google sign-in"],
    ["/events", "Account is no longer available"],
  ] as const)("preserves the unrelated 401 from %s", async (path, message) => {
    const url = path.startsWith("/auth/") ? path : `/api${path}`;
    mock.onPost(url).reply(401, { message });

    await expect(apiRequest(path, { method: "POST" })).rejects.toMatchObject({ status: 401, message });
    expect(mock.history.post.map(({ url }) => url)).toEqual([url]);
  });

  it("refreshes a protected email confirmation before retrying its code", async () => {
    mock.onPost("/auth/email-verifications/confirm").replyOnce(401, expiredAccessToken);
    mock.onPost("/auth/refresh").replyOnce(200, renewedToken);
    mock.onPost("/auth/email-verifications/confirm").replyOnce(200, { ...profile, token: "new-session" });

    await expect(confirmEmailVerification({ code: "012345" })).resolves.toEqual(profile);
    expect(mock.history.post.map(({ url }) => url)).toEqual([
      "/auth/email-verifications/confirm", "/auth/refresh", "/auth/email-verifications/confirm",
    ]);
  });

  it("does not replay a cancelled request after the shared refresh finishes", async () => {
    const controller = new AbortController();
    let resolveRefresh!: (response: [number, object]) => void;
    const pendingRefresh = new Promise<[number, object]>((resolve) => { resolveRefresh = resolve; });
    mock.onGet("/api/events").replyOnce(401, expiredAccessToken);
    mock.onPost("/auth/refresh").reply(() => pendingRefresh);
    mock.onGet("/api/users/me").replyOnce(401, expiredAccessToken);
    mock.onGet("/api/users/me").replyOnce(200, profile);

    const cancelled = expect(apiRequest("/events", { signal: controller.signal })).rejects.toThrow("cancelled");
    await vi.waitFor(() => expect(mock.history.post).toHaveLength(1));
    const account = apiRequest("/users/me");
    controller.abort();
    resolveRefresh([200, renewedToken]);

    await cancelled;
    await expect(account).resolves.toEqual(profile);
    expect(mock.history.get.filter(({ url }) => url === "/api/events")).toHaveLength(1);
    expect(mock.history.post).toHaveLength(1);
  });

  it("waits for an in-flight refresh before a new login sets its cookies", async () => {
    let resolveRefresh!: (response: [number, object]) => void;
    const pendingRefresh = new Promise<[number, object]>((resolve) => { resolveRefresh = resolve; });
    mock.onGet("/api/events").replyOnce(401, expiredAccessToken);
    mock.onPost("/auth/refresh").reply(() => pendingRefresh);
    mock.onPost("/auth/login").replyOnce(200, { ...profile, token: "new-session" });

    const cancelled = expect(apiRequest("/events")).rejects.toThrow("session change");
    await vi.waitFor(() => expect(mock.history.post).toHaveLength(1));
    const signingIn = login({ email: profile.email, password: "password" });
    resolveRefresh([200, renewedToken]);

    await cancelled;
    await expect(signingIn).resolves.toEqual(profile);
    expect(mock.history.post.map(({ url }) => url)).toEqual(["/auth/refresh", "/auth/login"]);
    expect(mock.history.get).toHaveLength(1);
  });

  it("discards a late protected response after a different session signs in", async () => {
    let resolveEvents!: (response: [number, object]) => void;
    const pendingEvents = new Promise<[number, object]>((resolve) => { resolveEvents = resolve; });
    mock.onGet("/api/events").reply(() => pendingEvents);
    mock.onPost("/auth/login").reply(200, { ...profile, token: "new-session" });

    const oldEvents = expect(apiRequest("/events")).rejects.toThrow("session change");
    await vi.waitFor(() => expect(mock.history.get).toHaveLength(1));
    await login({ email: profile.email, password: "password" });
    resolveEvents([200, [{ id: "old-event" }]]);

    await oldEvents;
  });

  it("shares an explicit refresh call and validates its response", async () => {
    mock.onPost("/auth/refresh").replyOnce(200, renewedToken);

    await expect(Promise.all([refreshSession(), refreshSession()])).resolves.toEqual([
      renewedToken.token, renewedToken.token,
    ]);
    expect(mock.history.post).toHaveLength(1);

    mock.onPost("/auth/refresh").replyOnce(200, {});
    await expect(refreshSession()).rejects.toMatchObject({ name: "ZodError" });
  });
});
