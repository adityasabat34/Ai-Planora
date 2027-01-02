"use client";

import { useEffect, type ReactNode } from "react";
import Link from "next/link";
import { CalendarDays, LogOut, Menu, X } from "lucide-react";
import { Brand } from "@/components/layout/brand";
import { Button } from "@/components/ui/button";
import { useLogoutMutation } from "@/features/auth/api/auth.mutations";
import { AccountStatus } from "@/features/auth/components/account-status";
import { useAccountAccess } from "@/features/auth/hooks/use-account-access";
import { useUiStore } from "@/stores/ui.store";

export function DashboardShell({ children }: { children: ReactNode }) {
  const { profile, account } = useAccountAccess("/calendar");

  if (!profile) {
    return (
      <main className="grid min-h-svh place-items-center p-6 text-center">
        <AccountStatus account={account} />
      </main>
    );
  }

  return (
    <div key={profile.id} className="min-h-svh md:grid md:grid-cols-[15rem_minmax(0,1fr)]">
      <DashboardNavigation name={profile.username ? `@${profile.username}` : profile.fullName} />
      <main className="min-w-0 px-5 py-8 sm:px-10 md:py-10">{children}</main>
    </div>
  );
}

function DashboardNavigation({ name }: { name: string }) {
  const logout = useLogoutMutation();
  const navigationOpen = useUiStore((state) => state.mobileNavigationOpen);
  const toggleNavigation = useUiStore((state) => state.toggleMobileNavigation);
  const closeNavigation = useUiStore((state) => state.closeMobileNavigation);

  // Don't carry an open mobile menu into the next session.
  useEffect(() => closeNavigation, [closeNavigation]);

  return (
    <>
      <header className="flex items-center justify-between border-b bg-card px-5 py-4 md:hidden">
        <Brand />
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={navigationOpen ? "Close navigation" : "Open navigation"}
          aria-expanded={navigationOpen}
          aria-controls="dashboard-navigation"
          onClick={toggleNavigation}
        >
          {navigationOpen ? <X aria-hidden="true" /> : <Menu aria-hidden="true" />}
        </Button>
      </header>

      <aside
        id="dashboard-navigation"
        className={`${navigationOpen ? "flex" : "hidden"} flex-col border-b bg-sidebar px-4 py-5 md:sticky md:top-0 md:flex md:h-svh md:overflow-y-auto md:border-r md:border-b-0`}
      >
        <div className="mb-8 hidden px-2 md:block"><Brand /></div>
        <nav aria-label="Dashboard" className="mb-5 space-y-2">
          <Link
            href="/calendar"
            aria-current="page"
            onClick={closeNavigation}
            className="flex items-center gap-3 rounded-lg bg-sidebar-accent px-3 py-3 text-sm font-medium text-sidebar-accent-foreground"
          >
            <CalendarDays className="size-4" aria-hidden="true" /> Calendar
          </Link>
        </nav>
        <div className="mt-auto space-y-2 border-t pt-4">
          <p className="truncate px-3 text-sm font-medium text-muted-foreground" title={name}>{name}</p>
          {logout.isError && (
            <p role="alert" className="px-3 text-sm text-destructive">Sign-out failed. Please try again.</p>
          )}
          <Button
            type="button"
            variant="ghost"
            className="h-11 w-full justify-start gap-3 px-3"
            onClick={() => logout.mutate()}
            disabled={logout.isPending}
          >
            <LogOut aria-hidden="true" />
            {logout.isPending ? "Signing out…" : "Sign out"}
          </Button>
        </div>
      </aside>
    </>
  );
}
