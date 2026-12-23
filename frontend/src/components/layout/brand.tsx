import Link from "next/link";
import { CalendarDays } from "lucide-react";

export function Brand() {
  return (
    <Link href="/" className="inline-flex shrink-0 items-center gap-2.5 font-semibold tracking-tight">
      <span className="flex size-9 items-center justify-center rounded-xl bg-primary text-primary-foreground">
        <CalendarDays className="size-5" aria-hidden="true" />
      </span>
      <span className="text-xl">Planora</span>
    </Link>
  );
}
