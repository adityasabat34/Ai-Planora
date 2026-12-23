import Link from "next/link";
import { Brand } from "@/components/layout/brand";
import { buttonVariants } from "@/components/ui/button";
import { LandingHero } from "@/features/landing/components/landing-hero";
import { ProductFeatures } from "@/features/landing/components/product-features";
import { FutureAutomation } from "@/features/landing/components/future-automation";

export default function HomePage() {
  return (
    <div className="min-h-svh bg-background">
      <header className="mx-auto flex max-w-7xl items-center justify-between gap-3 px-5 py-5 sm:px-8 lg:px-10">
        <Brand />
        <nav aria-label="Main navigation" className="hidden items-center gap-8 text-sm font-medium text-muted-foreground md:flex">
          <a href="#features" className="hover:text-primary">Features</a>
          <a href="#how-it-works" className="hover:text-primary">How it works</a>
          <a href="#coming-next" className="hover:text-primary">Coming next</a>
        </nav>
        <nav aria-label="Account" className="flex shrink-0 items-center gap-1 sm:gap-2">
          <Link href="/login" className={buttonVariants({ variant: "ghost", className: "px-2 sm:px-4" })}>
            Sign in
          </Link>
          <Link href="/register" className={buttonVariants({ className: "px-2.5 sm:px-4" })}>
            Get started
          </Link>
        </nav>
      </header>

      <main>
        <LandingHero />
        <ProductFeatures />
        <FutureAutomation />
      </main>

      <footer className="mx-auto flex max-w-7xl flex-col gap-5 border-t border-border px-5 py-8 sm:flex-row sm:items-center sm:justify-between sm:px-8 lg:px-10">
        <Brand />
        <nav aria-label="Footer navigation" className="flex flex-wrap items-center gap-5 text-sm font-medium text-muted-foreground">
          <a href="#features" className="hover:text-primary">Features</a>
          <a href="#how-it-works" className="hover:text-primary">How it works</a>
          <Link href="/login" className="hover:text-primary">Sign in</Link>
        </nav>
      </footer>
    </div>
  );
}
