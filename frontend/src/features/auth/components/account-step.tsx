"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { useCurrentUserQuery } from "@/features/account/api/account.queries";
import { useLogoutMutation } from "../api/auth.mutations";
import { getPostLoginPath } from "../utils/get-post-login-path";

export function AccountStep({ path }: { path: "/verify-email" | "/setup-username" }) {
  const router = useRouter();
  const account = useCurrentUserQuery();
  const logout = useLogoutMutation();
  const destination = account.data ? getPostLoginPath(account.data) : "/login";

  useEffect(() => {
    if (account.isSuccess && destination !== path) router.replace(destination);
  }, [account.isSuccess, destination, path, router]);

  if (account.isError) {
    return (
      <div className="space-y-4">
        <p role="alert">We couldn’t load your account.</p>
        <Button onClick={() => account.refetch()} disabled={account.isFetching}>Try again</Button>
      </div>
    );
  }

  if (!account.data || destination !== path) {
    return <p role="status">Checking your account…</p>;
  }

  return (
    <section className="space-y-5">
      <h1 className="text-3xl font-semibold tracking-tight">
        {path === "/verify-email" ? "Verify your email" : "Choose a username"}
      </h1>
      <p className="text-muted-foreground">
        Signed in as <span className="font-medium break-all text-foreground">{account.data.email}</span>
      </p>
      <p className="text-sm text-muted-foreground">
        {path === "/verify-email"
          ? "Verify this address to access your invitations and joined events."
          : "You need a username to access your calendar."}
      </p>
      {logout.isError && <p role="alert" className="text-sm text-destructive">Sign-out failed. Please try again.</p>}
      <div className="flex flex-wrap gap-3">
        <Button onClick={() => account.refetch()} disabled={account.isFetching || logout.isPending}>
          {account.isFetching ? "Checking…" : "Check again"}
        </Button>
        <Button variant="outline" onClick={() => logout.mutate()} disabled={logout.isPending}>
          {logout.isPending ? "Signing out…" : "Sign out"}
        </Button>
      </div>
    </section>
  );
}
