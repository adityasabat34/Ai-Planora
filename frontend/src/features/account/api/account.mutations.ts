"use client";

import { mutationOptions, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { ApiError } from "@/lib/api/client";
import type { AccountProfile } from "../schemas/account-profile.schema";
import { setUsername } from "./account.api";
import { cacheSessionProfile } from "./account.cache";
import { currentUserQueryKey, setUsernameMutationKey, usernameAvailabilityKey } from "./account.keys";

export function setUsernameMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: setUsernameMutationKey,
    mutationFn: setUsername,
    retry: false,
    networkMode: "always",
    gcTime: 0,
    onSuccess: (profile) => {
      const current = queryClient.getQueryData<AccountProfile | null>(currentUserQueryKey);
      if (current?.id === profile.id) return cacheSessionProfile(queryClient, profile);
    },
    onError: (error, { username }) => {
      if (!(error instanceof ApiError) || error.status !== 409) return;
      if (error.message === "Username is already in use") {
        queryClient.setQueryData(usernameAvailabilityKey(username), { username, available: false });
        return;
      }
      // Another tab may have completed setup while this form was open.
      return queryClient.invalidateQueries({ queryKey: currentUserQueryKey, exact: true });
    },
  });
}

export function useSetUsernameMutation() {
  return useMutation(setUsernameMutationOptions(useQueryClient()));
}
