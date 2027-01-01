"use client";

import { mutationOptions, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { cacheSessionProfile } from "@/features/account/api/account.cache";
import { confirmEmailVerification, login, logout, register, requestEmailVerification } from "./auth.api";

const authSessionScope = { id: "auth-session" };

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

export function registerMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: ["auth", "register"],
    mutationFn: register,
    retry: false,
    networkMode: "always",
    gcTime: 0,
    scope: authSessionScope,
    onSuccess: (profile) => cacheSessionProfile(queryClient, profile),
  });
}

export function useRegisterMutation() {
  const queryClient = useQueryClient();
  return useMutation(registerMutationOptions(queryClient));
}

export function logoutMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: ["auth", "logout"],
    mutationFn: logout,
    retry: false,
    networkMode: "always",
    gcTime: 0,
    scope: authSessionScope,
    onSuccess: () => cacheSessionProfile(queryClient, null),
  });
}

export function useLogoutMutation() {
  const queryClient = useQueryClient();
  return useMutation(logoutMutationOptions(queryClient));
}
