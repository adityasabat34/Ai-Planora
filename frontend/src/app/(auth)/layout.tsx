import type { ReactNode } from "react";
import { Brand } from "@/components/layout/brand";
import { AuthCard } from "@/features/auth/components/auth-card";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-svh max-w-7xl flex-col px-5 py-6 sm:px-10">
      <Brand />
      <div className="flex flex-1 items-center justify-center py-10">
        <AuthCard>{children}</AuthCard>
      </div>
    </main>
  );
}
