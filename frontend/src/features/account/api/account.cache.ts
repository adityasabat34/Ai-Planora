import type { QueryClient, QueryFilters } from "@tanstack/react-query";
import type { AccountProfile } from "../schemas/account-profile.schema";
import { currentUserQueryKey } from "./account.keys";

export function sessionDataQueryFilters(queryClient: QueryClient): QueryFilters {
  const currentUserQuery = queryClient.getQueryCache().find({
    queryKey: currentUserQueryKey,
    exact: true,
  });

  return { predicate: (query) => query !== currentUserQuery };
}

export async function cacheSessionProfile(queryClient: QueryClient, profile: AccountProfile | null) {
  // A new or expired session can change account identity or access permissions.
  await queryClient.cancelQueries();
  queryClient.removeQueries(sessionDataQueryFilters(queryClient));
  queryClient.setQueryData(currentUserQueryKey, profile);
}
