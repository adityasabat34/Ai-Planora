import Link from "next/link";

export default function LoginPage() {
  return (
    <section className="space-y-4">
      <h1 className="text-3xl font-semibold tracking-tight">Sign in</h1>
      <p className="text-muted-foreground">Account sign-in is being connected to Planora.</p>
      <p className="text-sm text-muted-foreground">
        New to Planora? <Link href="/register" className="font-medium text-primary underline-offset-4 hover:underline">Create an account</Link>
      </p>
    </section>
  );
}
