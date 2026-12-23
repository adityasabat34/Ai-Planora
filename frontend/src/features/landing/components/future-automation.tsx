import Link from "next/link";
import { ArrowRight, CalendarDays, Sparkles, Video } from "lucide-react";
import { ScrollReveal } from "@/components/animated/scroll-reveal";
import { buttonVariants } from "@/components/ui/button";

export function FutureAutomation() {
  return (
    <>
      <section id="coming-next" className="mx-auto max-w-7xl scroll-mt-8 px-5 sm:px-8 lg:px-10">
        <ScrollReveal className="grid overflow-hidden rounded-[2rem] bg-[#234b3c] px-6 py-10 text-white sm:px-10 sm:py-12 lg:grid-cols-[1fr_0.88fr] lg:items-center lg:gap-14 lg:px-14 lg:py-14">
          <div>
            <p className="inline-flex items-center gap-2 text-sm font-medium text-[#c2ddc8]"><Sparkles className="size-4" aria-hidden="true" /> Coming next</p>
            <h2 className="mt-4 max-w-md text-3xl leading-tight font-semibold tracking-[-0.045em] sm:text-4xl">A little help bringing your plans to life.</h2>
            <p className="mt-4 max-w-lg text-base leading-7 text-[#d2e3d5]">
              We are working on AI-assisted event drafting. Describe a plan and review a suggested title, schedule and event details before creating it.
            </p>
            <p className="mt-5 flex items-center gap-2.5 text-sm font-medium text-[#d2e3d5]"><Video className="size-4 shrink-0" aria-hidden="true" /> Google Meet link generation is also planned.</p>
          </div>

          <div className="mt-8 rounded-[1.3rem] border border-white/10 bg-white/8 p-4 sm:p-5 lg:mt-0">
            <div className="rounded-xl bg-[#173a2c] p-4">
              <p className="text-xs font-medium text-[#b6d1bd]">Example description</p>
              <p className="mt-2 text-sm leading-6 text-white">Plan a Sunday afternoon coffee with Riya and Maya at 4 PM.</p>
            </div>
            <div className="mt-3 rounded-xl bg-[#f1f6ed] p-4 text-[#234b3c]">
              <p className="flex items-center gap-2 text-xs font-semibold"><Sparkles className="size-3.5" aria-hidden="true" /> Suggested event draft</p>
              <p className="mt-2 font-semibold">Sunday coffee catch-up</p>
              <p className="mt-1.5 flex items-center gap-2 text-xs text-[#53665c]"><CalendarDays className="size-3.5" aria-hidden="true" /> Sunday · 4:00 PM · Venue to confirm</p>
              <p className="mt-3 text-xs font-medium text-[#53665c]">Review and edit before saving.</p>
            </div>
          </div>
        </ScrollReveal>
      </section>

      <section className="mx-auto flex max-w-4xl flex-col items-center px-5 py-18 text-center sm:px-8 sm:py-22">
        <ScrollReveal className="flex flex-col items-center">
          <h2 className="text-3xl leading-tight font-semibold tracking-[-0.04em] sm:text-4xl">Make your next plan with Planora.</h2>
          <Link href="/register" className={buttonVariants({ size: "lg", className: "mt-7 h-12 gap-3 px-5" })}>
            Get started <ArrowRight className="size-4" aria-hidden="true" />
          </Link>
        </ScrollReveal>
      </section>
    </>
  );
}
