"use client";

import { queryOptions, useQuery, type QueryFunctionContext } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import type { AccountProfile } from "../schemas/account-profile.schema";
import { usernameSchema } from "../schemas/username.schema";
import { getCurrentUser, getUsernameAvailability } from "./account.api";
import { sessionDataQueryFilters } from "./account.cache";
import { currentUserQueryKey, usernameAvailabilityKey } from "./account.keys";

async function fetchCurrentUser({ client, signal }: QueryFunctionContext<typeof currentUserQueryKey>) {
  const profile = await getCurrentUser(signal);
  signal.throwIfAborted();

  const previous = client.getQueryData<AccountProfile | null>(currentUserQueryKey);
  const sessionChanged = previous !== undefined && (
    previous?.id !== profile?.id ||
    previous?.emailVerified !== profile?.emailVerified ||
    previous?.onboardingRequired !== profile?.onboardingRequired
  );

  // A session change can be discovered during a refetch, including after another tab signs in.
  if (sessionChanged) {
    const filters = sessionDataQueryFilters(client);
    await client.cancelQueries(filters);
    signal.throwIfAborted();
    client.removeQueries(filters);
  }

  return profile;
}

export function currentUserQueryOptions() {
  return queryOptions({
    queryKey: currentUserQueryKey,
    queryFn: fetchCurrentUser,
    // Account access waits for a check on each mount, even with a fresh cache.
    refetchOnMount: "always",
    retry: false,
  });
}

export function useCurrentUserQuery() {
  return useQuery(currentUserQueryOptions());
}

export function useUsernameAvailability(input: string) {
  const username = usernameSchema.safeParse(input).data ?? "";
  const [debouncedUsername, setDebouncedUsername] = useState("");

  useEffect(() => {
    if (!username) return;
    const timer = window.setTimeout(() => setDebouncedUsername(username), 350);
    return () => window.clearTimeout(timer);
  }, [username]);

  return useQuery({
    queryKey: usernameAvailabilityKey(username),
    queryFn: ({ signal }) => getUsernameAvailability(username, signal),
    enabled: !!username && username === debouncedUsername,
    retry: false,
    gcTime: 0,
  });
}
