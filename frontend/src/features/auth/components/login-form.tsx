"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowRight, Eye, EyeOff, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ApiError } from "@/lib/api/client";
import { useLoginMutation } from "../api/auth.mutations";
import { loginSchema, type LoginCredentials } from "../schemas/login.schema";
import { getPostLoginPath } from "../utils/get-post-login-path";

export function LoginForm() {
  const router = useRouter();
  const loginMutation = useLoginMutation();
  const [showPassword, setShowPassword] = useState(false);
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
      <div className="space-y-2">
        <label htmlFor="login-email" className="block text-sm font-medium">Email address</label>
        <Input
          id="login-email"
          type="email"
          autoComplete="username"
          placeholder="you@example.com"
          required
          readOnly={busy}
          aria-invalid={!!errors.email}
          aria-describedby={errors.email ? "login-email-error" : undefined}
          {...register("email")}
        />
        {errors.email && (
          <p id="login-email-error" role="alert" className="text-sm text-destructive">{errors.email.message}</p>
        )}
      </div>

      <div className="space-y-2">
        <label htmlFor="login-password" className="block text-sm font-medium">Password</label>
        <div className="relative">
          <Input
            id="login-password"
            type={showPassword ? "text" : "password"}
            autoComplete="current-password"
            required
            readOnly={busy}
            aria-invalid={!!errors.password}
            aria-describedby={errors.password ? "login-password-error" : undefined}
            className="pr-12"
            {...register("password")}
          />
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="absolute top-1/2 right-1.5 size-9 -translate-y-1/2 text-muted-foreground"
            aria-label={showPassword ? "Hide password" : "Show password"}
            onClick={() => setShowPassword((visible) => !visible)}
          >
            {showPassword ? <EyeOff aria-hidden="true" /> : <Eye aria-hidden="true" />}
          </Button>
        </div>
        {errors.password && (
          <p id="login-password-error" role="alert" className="text-sm text-destructive">{errors.password.message}</p>
        )}
      </div>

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
