import { Button } from "@/components/ui/button";
import type { useCurrentUserQuery } from "@/features/account/api/account.queries";

export function AccountStatus({ account }: { account: ReturnType<typeof useCurrentUserQuery> }) {
  if (account.isError || account.isPaused) {
    return (
      <div className="space-y-4">
        <p role="alert">
          {account.isPaused ? "You’re offline. Reconnect to check your account." : "We couldn’t load your account."}
        </p>
        <Button onClick={() => account.refetch()} disabled={account.isFetching}>Try again</Button>
      </div>
    );
  }

  return <p role="status">Checking your account…</p>;
}
