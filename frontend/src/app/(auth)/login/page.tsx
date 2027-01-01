import Link from "next/link";
import { LoginForm } from "@/features/auth/components/login-form";

export const metadata = { title: "Sign in | Planora" };

export default function LoginPage() {
  return (
    <section className="space-y-7">
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Sign in</h1>
      <LoginForm />
      <p className="text-center text-sm text-muted-foreground">
        New to Planora? <Link href="/register" className="font-semibold text-primary underline-offset-4 hover:underline">Create an account</Link>
      </p>
    </section>
  );
}
