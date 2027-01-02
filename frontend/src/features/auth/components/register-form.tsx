"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/client";
import { useRequestEmailVerificationMutation } from "../api/auth.mutations";
import { registrationDetailsSchema, type RegistrationDetails } from "../schemas/register.schema";
import { AuthField } from "./auth-field";
import { RegistrationCodeForm } from "./registration-code-form";

export function RegisterForm() {
  const [details, setDetails] = useState<RegistrationDetails | null>(null);
  const requestCode = useRequestEmailVerificationMutation();
  const { register, handleSubmit, formState: { errors } } = useForm<RegistrationDetails>({
    resolver: zodResolver(registrationDetailsSchema),
    defaultValues: { fullName: "", email: "", password: "" },
  });

  function onSubmit(values: RegistrationDetails) {
    if (requestCode.isPending) return;
    requestCode.mutate({ email: values.email }, {
      onSuccess: () => setDetails(values),
    });
  }

  if (details && requestCode.data) {
    return (
      <RegistrationCodeForm
        details={details}
        initialExpiresAt={requestCode.data.expiresAt}
        onBack={() => {
          setDetails(null);
          requestCode.reset();
        }}
      />
    );
  }

  return (
    <form
      method="post"
      noValidate
      onSubmit={handleSubmit(onSubmit)}
      onChange={() => {
        if (requestCode.isError) requestCode.reset();
      }}
      className="space-y-5"
    >
      <AuthField
        id="register-name"
        label="Full name"
        autoComplete="name"
        readOnly={requestCode.isPending}
        error={errors.fullName?.message}
        {...register("fullName")}
      />
      <AuthField
        id="register-email"
        label="Email address"
        type="email"
        autoComplete="username"
        placeholder="you@example.com"
        readOnly={requestCode.isPending}
        error={errors.email?.message}
        {...register("email")}
      />
      <AuthField
        id="register-password"
        label="Password"
        type="password"
        autoComplete="new-password"
        placeholder="7–50 characters"
        readOnly={requestCode.isPending}
        error={errors.password?.message}
        {...register("password")}
      />
      {requestCode.isError && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {requestCode.error instanceof ApiError
            ? requestCode.error.message
            : "We couldn’t send your code. Please try again."}
        </p>
      )}
      <Button type="submit" disabled={requestCode.isPending} className="h-12 w-full gap-2 text-base font-semibold">
        {requestCode.isPending ? (
          <><LoaderCircle className="motion-safe:animate-spin" aria-hidden="true" /> Sending code…</>
        ) : (
          <>Send verification code <ArrowRight aria-hidden="true" /></>
        )}
      </Button>
    </form>
  );
}
