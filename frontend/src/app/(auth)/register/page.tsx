import Link from "next/link";

export default function RegisterPage() {
  return (
    <section className="space-y-4">
      <h1 className="text-3xl font-semibold tracking-tight">Create an account</h1>
      <p className="text-muted-foreground">Account registration is being connected to Planora.</p>
      <p className="text-sm text-muted-foreground">
        Already have an account? <Link href="/login" className="font-medium text-primary underline-offset-4 hover:underline">Sign in</Link>
      </p>
    </section>
  );
}
