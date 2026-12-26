"use client";

import { queryOptions, useQuery, type QueryFunctionContext } from "@tanstack/react-query";
import type { AccountProfile } from "../schemas/account-profile.schema";
import { getCurrentUser } from "./account.api";
import { sessionDataQueryFilters } from "./account.cache";
import { currentUserQueryKey } from "./account.keys";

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
    retry: false,
  });
}

export function useCurrentUserQuery() {
  return useQuery(currentUserQueryOptions());
}
