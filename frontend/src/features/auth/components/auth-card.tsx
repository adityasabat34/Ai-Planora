"use client";

import Image from "next/image";
import { usePathname } from "next/navigation";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

const slide = "motion-safe:transition-transform motion-safe:duration-500 motion-safe:ease-[cubic-bezier(0.22,1,0.36,1)]";
const mobileMotion = "(width < 48rem) and (prefers-reduced-motion: no-preference)";

export function AuthCard({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const isRegister = pathname === "/register";
  const card = useRef<HTMLDivElement>(null);
  const previousPath = useRef(pathname);

  useLayoutEffect(() => {
    const from = previousPath.current;
    previousPath.current = pathname;
    const switchingForms =
      (from === "/login" && isRegister) ||
      (from === "/register" && pathname === "/login");
    if (!switchingForms || !window.matchMedia(mobileMotion).matches) return;

    const angle = isRegister ? -80 : 80;
    const flip = card.current?.animate(
      [
        { transform: `perspective(1000px) rotateY(${angle}deg) scale(0.96)`, opacity: 0.35 },
        { transform: "perspective(1000px) rotateY(0deg) scale(1)", opacity: 1 },
      ],
      { duration: 380, easing: "cubic-bezier(0.22, 1, 0.36, 1)" },
    );
    return () => flip?.cancel();
  }, [pathname, isRegister]);

  return (
    <div
      ref={card}
      className="grid min-h-[32rem] w-full max-w-md overflow-hidden rounded-3xl border bg-card shadow-sm sm:min-h-[34rem] md:h-[36rem] md:max-w-4xl md:grid-cols-2 md:grid-rows-[minmax(0,1fr)] lg:max-w-5xl"
    >
      <div className={cn("relative z-10 hidden md:block", slide, isRegister && "md:translate-x-full")}>
        <Image
          src="/images/planora-brunch.webp"
          alt=""
          fill
          loading="eager"
          sizes="(min-width: 768px) 860px, 1px"
          className="object-cover"
        />
        <Image
          src="/images/planora-birthday.webp"
          alt=""
          fill
          loading="eager"
          sizes="(min-width: 768px) 576px, 1px"
          className={cn(
            "object-cover motion-safe:transition-opacity motion-safe:duration-500",
            isRegister ? "opacity-100" : "opacity-0",
          )}
        />
      </div>
      <div className={cn("min-w-0 md:overflow-y-auto", slide, isRegister && "md:-translate-x-full")}>
        <div className="flex min-h-full flex-col justify-center p-4 min-[22rem]:p-6 sm:p-9 md:p-8 lg:px-14">
          {children}
        </div>
      </div>
    </div>
  );
}
