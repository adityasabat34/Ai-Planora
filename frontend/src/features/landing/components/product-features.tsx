import { BellRing, CalendarDays, Check, CircleCheck, Clock3, ImagePlus, MapPin, MessageCircle, UserRoundPlus, UsersRound } from "lucide-react";
import { ScrollReveal } from "@/components/animated/scroll-reveal";

const features = [
  {
    icon: CalendarDays,
    title: "Plan ahead",
    description: "Schedule personal and group events days or months in advance, view overlapping plans and manage changes in your calendar.",
    color: "bg-[#e4efe5] text-[#27664f]",
  },
  {
    icon: UserRoundPlus,
    title: "Invite your friends",
    description: "Send email invitations, track RSVPs and get everyone on the same schedule when plans change.",
    color: "bg-[#f7ead3] text-[#8b6026]",
  },
  {
    icon: MessageCircle,
    title: "Keep the chat with the event",
    description: "Make plans in real time, share photos and files, and see when group members have read your messages.",
    color: "bg-[#e1ecf9] text-[#315987]",
  },
  {
    icon: MapPin,
    title: "Meet in the right place",
    description: "Search for a venue, confirm its map pin, save helpful address notes and share directions with your group.",
    color: "bg-[#f7e4db] text-[#985536]",
  },
  {
    icon: BellRing,
    title: "Stay on schedule",
    description: "Set reminders and personal event alerts, then follow invitations and reschedule updates in one notification feed.",
    color: "bg-[#eee5f5] text-[#75518b]",
  },
  {
    icon: ImagePlus,
    title: "Keep the group informed",
    description: "Post group notices, discuss the details in comments and collect event photos in a shared gallery.",
    color: "bg-[#e8eee3] text-[#49613a]",
  },
];

const steps = [
  { icon: CalendarDays, title: "Pick a date", description: "Give the plan a name, set its date and time, then choose a place." },
  { icon: UsersRound, title: "Bring everyone in", description: "Invite your friends and see who is joining the event." },
  { icon: CircleCheck, title: "Keep plans in sync", description: "Chat, follow updates, get reminders and find the venue when it is time to go." },
];

export function ProductFeatures() {
  return (
    <>
      <section id="features" className="scroll-mt-8 border-y border-border bg-card/70">
        <div className="mx-auto max-w-7xl px-5 py-16 sm:px-8 sm:py-20 lg:px-10">
          <ScrollReveal className="mb-9 grid gap-4 lg:grid-cols-[1.1fr_0.7fr] lg:items-end lg:gap-12">
            <h2 className="max-w-xl text-3xl leading-tight font-semibold tracking-[-0.04em] sm:text-4xl lg:text-[2.8rem]">
              Everything a great plan needs.
            </h2>
            <p className="max-w-md text-base leading-7 text-muted-foreground">
              From the first invitation to the last group message, Planora brings the details together in one place.
            </p>
          </ScrollReveal>

          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {features.map(({ icon: Icon, title, description, color }, index) => (
              <ScrollReveal key={title} delay={index % 3 * 90} className="h-full">
                <article className="flex h-full flex-col items-start rounded-2xl border bg-card p-5 sm:min-h-51 sm:p-6">
                  <div className={`mb-5 rounded-xl p-3 ${color}`}>
                    <Icon className="size-5" aria-hidden="true" />
                  </div>
                  <h3 className="text-lg leading-snug font-semibold tracking-tight">{title}</h3>
                  <p className="mt-2 max-w-sm text-sm leading-6 text-muted-foreground">{description}</p>
                </article>
              </ScrollReveal>
            ))}
          </div>
        </div>
      </section>

      <section id="how-it-works" className="mx-auto grid max-w-7xl scroll-mt-8 gap-9 px-5 py-16 sm:px-8 sm:py-20 lg:grid-cols-[0.9fr_1.1fr] lg:items-center lg:gap-18 lg:px-10">
        <ScrollReveal>
          <h2 className="max-w-lg text-3xl leading-tight font-semibold tracking-[-0.04em] sm:text-4xl lg:text-[2.8rem]">
            From idea to a date in the calendar.
          </h2>
          <div className="mt-7 space-y-6">
            {steps.map(({ icon: Icon, title, description }) => (
              <div key={title} className="flex items-start gap-4">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-secondary text-primary">
                  <Icon className="size-5" aria-hidden="true" />
                </div>
                <div>
                  <h3 className="font-semibold">{title}</h3>
                  <p className="mt-1 max-w-sm text-sm leading-6 text-muted-foreground">{description}</p>
                </div>
              </div>
            ))}
          </div>
        </ScrollReveal>

        <ScrollReveal delay={100} className="rounded-[2rem] border border-border bg-[#e5eee5] p-4 sm:p-6">
          <div aria-label="Example event updates" className="rounded-2xl border border-white/80 bg-card p-5 sm:p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-primary">Weekend brunch</p>
                <h3 className="mt-1 text-xl font-semibold tracking-tight">Everyone is in the loop.</h3>
              </div>
              <span className="rounded-xl bg-secondary p-2.5 text-primary"><BellRing className="size-5" aria-hidden="true" /></span>
            </div>
            <div className="mt-6 divide-y divide-border rounded-xl border">
              <div className="flex items-start gap-3 p-4">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-secondary text-primary"><Check className="size-4" aria-hidden="true" /></span>
                <div>
                  <p className="text-sm font-semibold">Maya accepted your invitation</p>
                  <p className="mt-1 text-xs text-muted-foreground">3 guests confirmed for Saturday.</p>
                </div>
              </div>
              <div className="flex items-start gap-3 p-4">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#e1ecf9] text-[#315987]"><MessageCircle className="size-4" aria-hidden="true" /></span>
                <div>
                  <p className="text-sm font-semibold">Aarav sent a message</p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">I can make it! See you at 11.</p>
                </div>
              </div>
              <div className="flex items-start gap-3 p-4">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#f7e4db] text-[#985536]"><MapPin className="size-4" aria-hidden="true" /></span>
                <div>
                  <p className="text-sm font-semibold">Venue confirmed</p>
                  <p className="mt-1 text-xs text-muted-foreground">The Garden Café · Shared with the group</p>
                </div>
              </div>
              <div className="flex items-start gap-3 p-4">
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-[#f7ead3] text-[#8b6026]"><Clock3 className="size-4" aria-hidden="true" /></span>
                <div>
                  <p className="text-sm font-semibold">Brunch reminder</p>
                  <p className="mt-1 text-xs text-muted-foreground">30 minutes before the event</p>
                </div>
              </div>
            </div>
            <p className="mt-4 text-center text-xs text-muted-foreground">Example event notifications</p>
          </div>
        </ScrollReveal>
      </section>
    </>
  );
}
