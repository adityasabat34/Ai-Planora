"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/client";
import { useLoginMutation } from "../api/auth.mutations";
import { loginSchema, type LoginCredentials } from "../schemas/login.schema";
import { getPostLoginPath } from "../utils/get-post-login-path";
import { AuthField } from "./auth-field";

export function LoginForm() {
  const router = useRouter();
  const loginMutation = useLoginMutation();
  const { register, handleSubmit, formState: { errors } } = useForm<LoginCredentials>({
    resolver: zodResolver(loginSchema),
    defaultValues: { email: "", password: "" },
  });

  const busy = loginMutation.isPending || loginMutation.isSuccess;

  function onSubmit(values: LoginCredentials) {
    if (busy) return;
    loginMutation.mutate(values, {
      onSuccess: (profile) => router.replace(getPostLoginPath(profile)),
    });
  }

  return (
    <form
      method="post"
      noValidate
      onSubmit={handleSubmit(onSubmit)}
      onChange={() => {
        if (loginMutation.isError) loginMutation.reset();
      }}
      className="space-y-5"
    >
      <AuthField
        id="login-email"
        label="Email address"
        type="email"
        autoComplete="username"
        placeholder="you@example.com"
        readOnly={busy}
        error={errors.email?.message}
        {...register("email")}
      />
      <AuthField
        id="login-password"
        label="Password"
        type="password"
        autoComplete="current-password"
        readOnly={busy}
        error={errors.password?.message}
        {...register("password")}
      />

      {loginMutation.isError && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {loginMutation.error instanceof ApiError && loginMutation.error.status === 401
            ? loginMutation.error.message
            : "We couldn’t sign you in. Please try again."}
        </p>
      )}

      <Button type="submit" disabled={busy} className="h-12 w-full gap-2 text-base font-semibold">
        {busy ? (
          <><LoaderCircle className="motion-safe:animate-spin" aria-hidden="true" /> Signing in…</>
        ) : (
          <>Sign in <ArrowRight aria-hidden="true" /></>
        )}
      </Button>
    </form>
  );
}
