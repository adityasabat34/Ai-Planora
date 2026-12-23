import Image from "next/image";
import Link from "next/link";
import { ArrowDown, ArrowRight, CalendarDays, Check, Clock3, MapPin, MessageCircle, UsersRound } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const week = [
  { day: "Mon", date: 14, event: null, shortEvent: "", tone: "" },
  { day: "Tue", date: 15, event: "Team sync", shortEvent: "Sync", tone: "bg-[#e0edff] text-[#315987]" },
  { day: "Wed", date: 16, event: null, shortEvent: "", tone: "" },
  { day: "Thu", date: 17, event: "Study group", shortEvent: "Study", tone: "bg-[#f4e9d3] text-[#815c26]" },
  { day: "Fri", date: 18, event: null, shortEvent: "", tone: "" },
  { day: "Sat", date: 19, event: "Weekend brunch", shortEvent: "Brunch", tone: "bg-primary text-primary-foreground" },
  { day: "Sun", date: 20, event: "Morning walk", shortEvent: "Walk", tone: "bg-secondary text-secondary-foreground" },
];

const guests = [
  { name: "Aarav", initial: "A", tone: "bg-[#f5dfb8] text-[#724f28]" },
  { name: "Maya", initial: "M", tone: "bg-[#dbe8f8] text-[#30577d]" },
  { name: "Riya", initial: "R", tone: "bg-[#eadde9] text-[#684765]" },
];

export function LandingHero() {
  return (
    <section className="mx-auto grid max-w-7xl gap-10 px-5 pt-14 pb-18 sm:px-8 sm:pt-20 lg:grid-cols-[0.88fr_1.12fr] lg:items-center lg:gap-14 lg:px-10 lg:pt-18 lg:pb-24">
      <div className="max-w-xl space-y-6 motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-3 motion-safe:duration-700">
        <h1 className="text-[clamp(2.8rem,6vw,4.7rem)] leading-[1.04] font-semibold tracking-[-0.055em]">
          Make time for <span className="text-primary">what matters.</span>
        </h1>
        <p className="max-w-md text-lg leading-8 text-muted-foreground">
          Plan your future events, invite your friends, find the right place and keep every conversation connected to the plan.
        </p>
        <div className="flex flex-wrap items-center gap-3 pt-1">
          <Link href="/register" className={buttonVariants({ size: "lg", className: "h-12 gap-3 px-5" })}>
            Create your account <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
          <a href="#features" className="inline-flex h-12 items-center gap-2 rounded-lg px-3 text-sm font-semibold text-primary hover:bg-secondary">
            Explore features <ArrowDown className="size-4" aria-hidden="true" />
          </a>
        </div>
      </div>

      <div aria-label="Example Planora calendar and group event" className="min-w-0 rounded-[2rem] bg-[#e5eee5] p-3 sm:p-5 lg:p-6">
        <div className="overflow-hidden rounded-[1.45rem] border border-white/80 bg-card shadow-[0_18px_45px_-25px_#183e2e75]">
          <div className="flex items-center justify-between gap-2 border-b px-4 py-4 sm:px-5">
            <div className="flex min-w-0 items-center gap-3">
              <span className="rounded-xl bg-secondary p-2.5 text-primary">
                <CalendarDays className="size-5" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <p className="truncate text-sm font-semibold sm:text-base">June 2027</p>
                <p className="text-xs text-muted-foreground">Week of June 14</p>
              </div>
            </div>
            <span className="shrink-0 rounded-md bg-muted px-2.5 py-1.5 text-xs font-medium text-muted-foreground">Week</span>
          </div>

          <div className="grid grid-cols-7 divide-x divide-border border-b">
            {week.map(({ day, date, event, shortEvent, tone }) => (
              <div key={day} className="min-w-0 p-1.5 text-center sm:p-2">
                <p className="text-[10px] font-medium text-muted-foreground sm:text-xs">{day}</p>
                <p className={cn("mx-auto mt-1 flex size-7 items-center justify-center rounded-full text-xs font-semibold sm:text-sm", date === 19 && "bg-primary text-primary-foreground")}>
                  {date}
                </p>
                <div className="mt-2 min-h-9 sm:min-h-14">
                  {event && (
                    <span className={cn("block rounded-md px-0.5 py-1.5 text-center text-[9px] leading-tight font-medium sm:px-1 sm:text-left sm:text-[10px]", tone)}>
                      <span aria-hidden="true" className="block truncate sm:hidden">{shortEvent}</span>
                      <span className="sr-only sm:not-sr-only">{event}</span>
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>

          <article className="m-3 overflow-hidden rounded-xl border border-border sm:m-4">
            <div className="grid gap-4 p-3 sm:grid-cols-[0.8fr_1.2fr] sm:gap-5 sm:p-4">
              <div className="relative aspect-[16/9] overflow-hidden rounded-lg sm:aspect-auto sm:min-h-36">
                <Image
                  src="/images/planora-brunch.webp"
                  alt="Friends meeting for brunch in a leafy outdoor café"
                  fill
                  loading="eager"
                  sizes="(max-width: 640px) 85vw, 260px"
                  className="object-cover"
                />
              </div>
              <div className="flex min-w-0 flex-col justify-center gap-2">
                <p className="text-xs font-semibold text-primary">Upcoming group event</p>
                <h2 className="text-lg leading-snug font-semibold sm:text-xl">Weekend brunch</h2>
                <p className="flex items-center gap-2 text-xs text-muted-foreground"><Clock3 className="size-3.5 shrink-0" aria-hidden="true" /> Sat, Jun 19 · 11:00 AM</p>
                <p className="flex items-center gap-2 text-xs text-muted-foreground"><MapPin className="size-3.5 shrink-0" aria-hidden="true" /> The Garden Café</p>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <div className="flex -space-x-1.5" aria-label="Aarav, Maya and Riya">
                    {guests.map(({ name, initial, tone }) => (
                      <span key={name} className={cn("flex size-6 items-center justify-center rounded-full border-2 border-card text-[10px] font-semibold", tone)}>{initial}</span>
                    ))}
                  </div>
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-primary"><Check className="size-3.5" aria-hidden="true" /> 3 going</span>
                </div>
              </div>
            </div>
            <div className="grid grid-cols-2 divide-x divide-border border-t bg-background text-sm font-medium text-muted-foreground">
              <span className="flex items-center justify-center gap-2 px-2 py-2.5"><UsersRound className="size-4 text-primary" aria-hidden="true" /> Guest list</span>
              <span className="flex items-center justify-center gap-2 px-2 py-2.5"><MessageCircle className="size-4 text-primary" aria-hidden="true" /> Group chat</span>
            </div>
          </article>
        </div>
        <p className="px-2 pt-3 text-center text-xs text-[#476052]">Example calendar and event preview</p>
      </div>
    </section>
  );
}
