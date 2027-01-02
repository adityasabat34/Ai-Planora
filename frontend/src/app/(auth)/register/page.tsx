import Link from "next/link";
import { RegisterForm } from "@/features/auth/components/register-form";

export const metadata = { title: "Create an account | Planora" };

export default function RegisterPage() {
  return (
    <section className="space-y-7">
      <h1 className="text-3xl font-semibold tracking-tight sm:text-4xl">Create an account</h1>
      <RegisterForm />
      <p className="text-center text-sm text-muted-foreground">
        Already have an account? <Link href="/login" className="font-semibold text-primary underline-offset-4 hover:underline">Sign in</Link>
      </p>
    </section>
  );
}
