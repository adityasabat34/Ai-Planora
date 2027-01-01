import Image from "next/image";
import type { ReactNode } from "react";
import { Brand } from "@/components/layout/brand";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto flex min-h-svh max-w-7xl flex-col px-5 py-6 sm:px-10">
      <Brand />
      <div className="flex flex-1 items-center justify-center py-10">
        <div className="grid w-full max-w-md overflow-hidden rounded-3xl border bg-card shadow-sm md:max-w-4xl md:grid-cols-2 lg:max-w-5xl">
          <div className="relative hidden min-h-[30rem] md:block">
            <Image
              src="/images/planora-brunch.webp"
              alt=""
              fill
              loading="eager"
              sizes="(min-width: 768px) 860px, 1px"
              className="object-cover"
            />
          </div>
          <div className="flex min-w-0 flex-col justify-center p-6 sm:p-9 lg:p-14">
            {children}
          </div>
        </div>
      </div>
    </main>
  );
}
