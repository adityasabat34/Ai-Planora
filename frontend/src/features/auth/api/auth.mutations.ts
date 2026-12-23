"use client";

import { mutationOptions, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { currentUserQueryKey } from "@/features/account/api/account.keys";
import type { AccountProfile } from "@/features/account/schemas/account-profile.schema";
import { confirmEmailVerification, login, requestEmailVerification } from "./auth.api";

const authSessionScope = { id: "auth-session" };

async function cacheSessionProfile(queryClient: QueryClient, profile: AccountProfile) {
  // A new session can change account identity or access permissions.
  await queryClient.cancelQueries();
  const currentUserQuery = queryClient.getQueryCache().find({
    queryKey: currentUserQueryKey,
    exact: true,
  });
  queryClient.removeQueries({ predicate: (query) => query !== currentUserQuery });
  queryClient.setQueryData(currentUserQueryKey, profile);
}

export function loginMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: ["auth", "login"],
    mutationFn: login,
    retry: false,
    networkMode: "always",
    gcTime: 0,
    scope: authSessionScope,
    onSuccess: (profile) => cacheSessionProfile(queryClient, profile),
  });
}

export function useLoginMutation() {
  const queryClient = useQueryClient();
  return useMutation(loginMutationOptions(queryClient));
}

export function requestEmailVerificationMutationOptions() {
  return mutationOptions({
    mutationKey: ["auth", "email-verifications", "request"],
    mutationFn: requestEmailVerification,
    retry: false,
    networkMode: "always",
    gcTime: 0,
  });
}

export function useRequestEmailVerificationMutation() {
  return useMutation(requestEmailVerificationMutationOptions());
}

export function confirmEmailVerificationMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: ["auth", "email-verifications", "confirm"],
    mutationFn: confirmEmailVerification,
    retry: false,
    networkMode: "always",
    gcTime: 0,
    scope: authSessionScope,
    onSuccess: (profile) => cacheSessionProfile(queryClient, profile),
  });
}

export function useConfirmEmailVerificationMutation() {
  const queryClient = useQueryClient();
  return useMutation(confirmEmailVerificationMutationOptions(queryClient));
}
