import { environmentManager, QueryClient } from "@tanstack/react-query";
import { cacheSessionProfile } from "@/features/account/api/account.cache";
import { setSessionExpiredHandler } from "@/lib/api/client";

let browserQueryClient: QueryClient | undefined;

export function getQueryClient(): QueryClient {
  if (environmentManager.isServer()) {
    return new QueryClient();
  }

  if (!browserQueryClient) {
    const queryClient = new QueryClient();
    setSessionExpiredHandler(() => cacheSessionProfile(queryClient, null));
    browserQueryClient = queryClient;
  }
  return browserQueryClient;
}
