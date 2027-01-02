export const currentUserQueryKey = ["account", "me"] as const;
export const usernameAvailabilityKey = (username: string) => ["account", "username-availability", username] as const;
export const setUsernameMutationKey = ["account", "set-username"] as const;
