"use client";

import { useIsMutating } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { setUsernameMutationKey } from "@/features/account/api/account.keys";
import { useLogoutMutation } from "../api/auth.mutations";
import { useAccountAccess } from "../hooks/use-account-access";
import { AccountStatus } from "./account-status";
import { UsernameForm } from "./username-form";

export function AccountStep({ path }: { path: "/verify-email" | "/setup-username" }) {
  const { account, profile } = useAccountAccess(path);
  const logout = useLogoutMutation();
  const savingUsername = useIsMutating({ mutationKey: setUsernameMutationKey }) > 0;

  if (!profile) return <AccountStatus account={account} />;

  return (
    <section className="space-y-5">
      <h1 className="text-3xl font-semibold tracking-tight">
        {path === "/verify-email" ? "Verify your email" : "Choose a username"}
      </h1>
      <p className="text-muted-foreground">
        Signed in as <span className="font-medium break-all text-foreground">{profile.email}</span>
      </p>
      {path === "/setup-username" ? (
        <UsernameForm key={profile.id} signingOut={logout.isPending} />
      ) : (
        <p className="text-sm text-muted-foreground">
          Verify this address to access your invitations and joined events.
        </p>
      )}
      {logout.isError && <p role="alert" className="text-sm text-destructive">Sign-out failed. Please try again.</p>}
      <div className="flex flex-wrap gap-3">
        {path === "/verify-email" && (
          <Button onClick={() => account.refetch()} disabled={account.isFetching || logout.isPending}>
            {account.isFetching ? "Checking…" : "Check again"}
          </Button>
        )}
        <Button variant="outline" onClick={() => logout.mutate()} disabled={logout.isPending || savingUsername}>
          {logout.isPending ? "Signing out…" : "Sign out"}
        </Button>
      </div>
    </section>
  );
}
