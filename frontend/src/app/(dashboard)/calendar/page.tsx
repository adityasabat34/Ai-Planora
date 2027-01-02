import { CalendarDays } from "lucide-react";

export default function CalendarPage() {
  return (
    <section className="space-y-6">
      <h1 className="text-3xl font-semibold tracking-tight">Calendar</h1>
      <div className="flex min-h-80 flex-col items-center justify-center gap-3 rounded-2xl border bg-card p-6 text-center">
        <div className="rounded-xl bg-secondary p-3 text-primary">
          <CalendarDays aria-hidden="true" />
        </div>
        <h2 className="text-lg font-semibold">Your calendar is coming together</h2>
        <p className="max-w-sm text-sm text-muted-foreground">Your account is ready. Soon you’ll be able to create events and see shared plans here.</p>
      </div>
    </section>
  );
}
