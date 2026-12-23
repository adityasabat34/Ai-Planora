"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import { CalendarDays, Menu, X } from "lucide-react";
import { Brand } from "@/components/layout/brand";
import { Button } from "@/components/ui/button";
import { useUiStore } from "@/stores/ui.store";

export function DashboardShell({ children }: { children: ReactNode }) {
  const navigationOpen = useUiStore((state) => state.mobileNavigationOpen);
  const toggleNavigation = useUiStore((state) => state.toggleMobileNavigation);
  const closeNavigation = useUiStore((state) => state.closeMobileNavigation);

  return (
    <div className="min-h-svh md:grid md:grid-cols-[15rem_minmax(0,1fr)]">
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

      <aside className={`${navigationOpen ? "block" : "hidden"} border-b bg-sidebar px-4 py-5 md:block md:min-h-svh md:border-r md:border-b-0`}>
        <div className="mb-8 hidden px-2 md:block"><Brand /></div>
        <nav id="dashboard-navigation" aria-label="Dashboard" className="space-y-2">
          <Link
            href="/calendar"
            aria-current="page"
            onClick={closeNavigation}
            className="flex items-center gap-3 rounded-lg bg-sidebar-accent px-3 py-3 text-sm font-medium text-sidebar-accent-foreground"
          >
            <CalendarDays className="size-4" aria-hidden="true" /> Calendar
          </Link>
        </nav>
      </aside>

      <main className="min-w-0 px-5 py-8 sm:px-10 md:py-10">{children}</main>
    </div>
  );
}
