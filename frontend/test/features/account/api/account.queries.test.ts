import { MutationObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import MockAdapter from "axios-mock-adapter";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { currentUserQueryKey } from "@/features/account/api/account.keys";
import { currentUserQueryOptions } from "@/features/account/api/account.queries";
import { loginMutationOptions } from "@/features/auth/api/auth.mutations";
import { apiClient } from "@/lib/api/client";

const profile = {
  id: "user-1",
  fullName: "Test User",
  email: "adi@example.com",
  username: null,
  emailVerified: true,
  onboardingRequired: true,
};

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

describe("current user query", () => {
  it("loads the signed-in account on demand and shares the cached profile", async () => {
    mock.onGet("/api/users/me").reply(200, profile);
    const observer = new QueryObserver(queryClient, currentUserQueryOptions());
    const unsubscribe = observer.subscribe(() => {});

    try {
      expect(observer.getCurrentResult().isPending).toBe(true);
      await vi.waitFor(() => expect(observer.getCurrentResult().data).toEqual(profile));
      expect(observer.getCurrentResult().isSuccess).toBe(true);
      expect(queryClient.getQueryData(currentUserQueryKey)).toEqual(profile);
      expect(mock.history.get).toHaveLength(1);
    } finally {
      unsubscribe();
    }
  });

  it("uses the existing account profile while revalidating and keeps data for the same session", async () => {
    queryClient.setQueryData(currentUserQueryKey, profile);
    queryClient.setQueryData(["events"], [{ id: "event-1" }]);
    mock.onGet("/api/users/me").reply(200, { ...profile, fullName: "Updated User" });
    const observer = new QueryObserver(queryClient, currentUserQueryOptions());
    const unsubscribe = observer.subscribe(() => {});

    try {
      expect(observer.getCurrentResult().data).toEqual(profile);
      expect(observer.getCurrentResult().isFetchedAfterMount).toBe(false);
      await vi.waitFor(() => expect(observer.getCurrentResult().data?.fullName).toBe("Updated User"));
      expect(observer.getCurrentResult().isFetchedAfterMount).toBe(true);
      expect(queryClient.getQueryData(["events"])).toEqual([{ id: "event-1" }]);
    } finally {
      unsubscribe();
    }
  });

  it("distinguishes a cached sign-out from a session restored on mount", async () => {
    queryClient.setDefaultOptions({ queries: { staleTime: 60_000 } });
    queryClient.setQueryData(currentUserQueryKey, null);
    const ready = { ...profile, username: "ready", onboardingRequired: false };
    mock.onGet("/api/users/me").reply(200, ready);
    const observer = new QueryObserver(queryClient, currentUserQueryOptions());
    const unsubscribe = observer.subscribe(() => {});

    try {
      expect(observer.getCurrentResult()).toMatchObject({ data: null, isFetchedAfterMount: false });
      await vi.waitFor(() => expect(observer.getCurrentResult()).toMatchObject({
        data: ready,
        isSuccess: true,
        isFetchedAfterMount: true,
      }));
    } finally {
      unsubscribe();
    }
  });

  it("caches null for a signed-out user and clears the previous session's data", async () => {
    queryClient.setQueryData(currentUserQueryKey, profile);
    queryClient.setQueryData(["events"], [{ id: "event-1" }]);
    mock.onGet("/api/users/me").reply(401, { message: "Invalid or expired access token" });
    mock.onPost("/auth/refresh").reply(401, { message: "Invalid or expired refresh token" });

    await expect(queryClient.fetchQuery(currentUserQueryOptions())).resolves.toBeNull();
    expect(queryClient.getQueryData(currentUserQueryKey)).toBeNull();
    expect(queryClient.getQueryData(["events"])).toBeUndefined();
    expect(mock.history.get).toHaveLength(1);
    expect(mock.history.post).toHaveLength(1);
  });

  it("discards the old session's data when revalidation discovers a different account", async () => {
    const nextProfile = { ...profile, id: "user-2", email: "other@example.com" };
    queryClient.setQueryData(currentUserQueryKey, profile);
    queryClient.setQueryData(["events"], [{ id: "old-event" }]);
    mock.onGet("/api/users/me").reply(200, nextProfile);

    await expect(queryClient.fetchQuery(currentUserQueryOptions())).resolves.toEqual(nextProfile);
    expect(queryClient.getQueryData(currentUserQueryKey)).toEqual(nextProfile);
    expect(queryClient.getQueryData(["events"])).toBeUndefined();
  });

  it("exposes request failures without treating them as logout or retrying", async () => {
    queryClient.setQueryData(currentUserQueryKey, profile);
    mock.onGet("/api/users/me").networkError();

    await expect(queryClient.fetchQuery(currentUserQueryOptions())).rejects.toMatchObject({ message: "Network Error" });
    expect(queryClient.getQueryState(currentUserQueryKey)?.status).toBe("error");
    expect(queryClient.getQueryData(currentUserQueryKey)).toEqual(profile);
    expect(mock.history.get).toHaveLength(1);
  });

  it("cancels an old profile fetch when login establishes a new session", async () => {
    const nextProfile = { ...profile, id: "user-2", email: "other@example.com" };
    let resolveOldProfile!: (response: [number, object]) => void;
    const oldResponse = new Promise<[number, object]>((resolve) => {
      resolveOldProfile = resolve;
    });
    mock.onGet("/api/users/me").reply(() => oldResponse);
    mock.onPost("/auth/login").reply(200, { ...nextProfile, token: "new-access-token" });

    const pending = queryClient.fetchQuery(currentUserQueryOptions());
    const cancelled = expect(pending).rejects.toThrow("CancelledError");
    await vi.waitFor(() => expect(mock.history.get).toHaveLength(1));

    const login = new MutationObserver(queryClient, loginMutationOptions(queryClient));
    await login.mutate({ email: nextProfile.email, password: "example" });
    await cancelled;
    expect(mock.history.get[0].signal?.aborted).toBe(true);
    resolveOldProfile([200, profile]);
    await oldResponse;

    expect(queryClient.getQueryData(currentUserQueryKey)).toEqual(nextProfile);
  });
});
