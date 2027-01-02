"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowRight, Check, LoaderCircle } from "lucide-react";
import { useForm, useWatch } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { useSetUsernameMutation } from "@/features/account/api/account.mutations";
import { useUsernameAvailability } from "@/features/account/api/account.queries";
import { setUsernameSchema, type SetUsernameInput } from "@/features/account/schemas/username.schema";
import { ApiError } from "@/lib/api/client";
import { AuthField } from "./auth-field";

export function UsernameForm({ signingOut }: { signingOut: boolean }) {
  const save = useSetUsernameMutation();
  const { control, register, handleSubmit, formState: { errors, isValid } } = useForm<SetUsernameInput>({
    resolver: zodResolver(setUsernameSchema),
    defaultValues: { username: "" },
    mode: "onChange",
  });
  const username = useWatch({ control, name: "username" });
  const availability = useUsernameAvailability(username);
  const busy = signingOut || save.isPending || save.isSuccess;
  const checking = availability.isPending || availability.isFetching;
  const result = isValid && !checking && !availability.isError ? availability.data : undefined;
  const taken = result?.available === false;

  function onSubmit(values: SetUsernameInput) {
    if (!busy && result?.available) save.mutate(values);
  }

  return (
    <form
      method="post"
      noValidate
      onSubmit={handleSubmit(onSubmit)}
      onChange={() => {
        if (save.isError) save.reset();
      }}
      className="space-y-5"
    >
      <div className="space-y-2">
        <AuthField
          id="setup-username"
          label="Username"
          placeholder="alex_27"
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          readOnly={busy}
          aria-describedby="username-hint"
          error={errors.username?.message ?? (taken ? "This username is taken. Try another." : undefined)}
          {...register("username")}
        />
        <div id="username-hint" role="status" className="text-sm text-muted-foreground">
          {!isValid && !errors.username && "Use 3–30 letters, numbers, or underscores."}
          {isValid && checking && "Checking availability…"}
          {result?.available && (
            <span className="flex items-center gap-1.5 text-primary">
              <Check className="size-4" aria-hidden="true" /> {result.username} is available
            </span>
          )}
          {isValid && availability.isError && !checking && (
            <span>
              Couldn’t check availability.{" "}
              <Button type="button" variant="link" className="h-auto p-0" onClick={() => availability.refetch()}>
                Try again
              </Button>
            </span>
          )}
        </div>
      </div>
      {save.isError && !taken && (
        <p role="alert" className="text-sm text-destructive">
          {save.error instanceof ApiError ? save.error.message : "We couldn’t save your username. Please try again."}
        </p>
      )}
      <Button type="submit" disabled={busy || !result?.available} className="h-12 w-full gap-2 text-base font-semibold">
        {save.isPending || save.isSuccess ? (
          <><LoaderCircle className="motion-safe:animate-spin" aria-hidden="true" /> Saving…</>
        ) : (
          <>Save username <ArrowRight aria-hidden="true" /></>
        )}
      </Button>
    </form>
  );
}
