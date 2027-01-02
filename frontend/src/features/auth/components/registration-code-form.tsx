"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowLeft, ArrowRight, LoaderCircle } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api/client";
import { useRegisterMutation, useRequestEmailVerificationMutation } from "../api/auth.mutations";
import { confirmEmailVerificationSchema, type EmailVerificationConfirmation } from "../schemas/email-verification.schema";
import type { RegistrationDetails } from "../schemas/register.schema";
import { getPostLoginPath } from "../utils/get-post-login-path";
import { AuthField } from "./auth-field";

type RegistrationCodeFormProps = {
  details: RegistrationDetails;
  initialExpiresAt: string;
  onBack: () => void;
};

const RESEND_COOLDOWN_SECONDS = 60;

export function RegistrationCodeForm({ details, initialExpiresAt, onBack }: RegistrationCodeFormProps) {
  const router = useRouter();
  const registration = useRegisterMutation();
  const resend = useRequestEmailVerificationMutation();
  const [expiresAt, setExpiresAt] = useState(initialExpiresAt);
  const [secondsLeft, setSecondsLeft] = useState(RESEND_COOLDOWN_SECONDS);
  const { register, handleSubmit, resetField, setFocus, formState: { errors } } = useForm<EmailVerificationConfirmation>({
    resolver: zodResolver(confirmEmailVerificationSchema),
    defaultValues: { code: "" },
  });
  const busy = registration.isPending || registration.isSuccess || resend.isPending;
  const error = registration.error ?? resend.error;

  useEffect(() => {
    setFocus("code");
    const readyAt = Date.now() + RESEND_COOLDOWN_SECONDS * 1000;
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((readyAt - Date.now()) / 1000));
      setSecondsLeft(remaining);
      if (remaining === 0) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt, setFocus]);

  function onSubmit({ code }: EmailVerificationConfirmation) {
    if (busy) return;
    resend.reset();
    registration.mutate({ ...details, code }, {
      onSuccess: (profile) => router.replace(getPostLoginPath(profile)),
    });
  }

  function resendCode() {
    registration.reset();
    resend.mutate({ email: details.email }, {
      onSuccess: (response) => {
        resetField("code");
        setSecondsLeft(RESEND_COOLDOWN_SECONDS);
        setExpiresAt(response.expiresAt);
      },
    });
  }

  return (
    <form
      method="post"
      noValidate
      onSubmit={handleSubmit(onSubmit)}
      onChange={() => {
        if (registration.isError) registration.reset();
      }}
      className="space-y-5"
    >
      <p className="text-sm leading-6 text-pretty text-muted-foreground">
        We sent a six-digit code to <span className="font-medium wrap-anywhere text-foreground">{details.email}</span>.
        {" "}It expires at {new Date(expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}.
      </p>
      <AuthField
        id="register-code"
        label="Verification code"
        type="text"
        autoComplete="one-time-code"
        inputMode="numeric"
        readOnly={busy}
        className="text-center font-mono text-xl tracking-[0.35em] md:text-xl"
        error={errors.code?.message}
        {...register("code")}
      />
      {error && (
        <p role="alert" className="rounded-lg bg-destructive/10 px-4 py-3 text-sm text-destructive">
          {error instanceof ApiError ? error.message : "We couldn’t complete your request. Please try again."}
        </p>
      )}
      <Button type="submit" disabled={busy} className="h-12 w-full gap-2 text-base font-semibold">
        {registration.isPending || registration.isSuccess ? (
          <><LoaderCircle className="motion-safe:animate-spin" aria-hidden="true" /> Creating account…</>
        ) : (
          <>Create account <ArrowRight aria-hidden="true" /></>
        )}
      </Button>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="ghost" disabled={busy} onClick={onBack}>
          <ArrowLeft aria-hidden="true" /> Edit details
        </Button>
        <Button type="button" variant="link" disabled={busy || secondsLeft > 0} onClick={resendCode}>
          {resend.isPending ? "Sending…" : secondsLeft > 0 ? `Resend in ${secondsLeft}s` : "Resend code"}
        </Button>
      </div>
    </form>
  );
}
