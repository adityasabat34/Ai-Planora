"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useCurrentUserQuery } from "@/features/account/api/account.queries";
import { getPostLoginPath } from "../utils/get-post-login-path";

export function useAccountAccess(requiredPath: ReturnType<typeof getPostLoginPath>) {
  const router = useRouter();
  const account = useCurrentUserQuery();

  // A cached profile (or cached sign-out) can belong to a previous session.
  const checked = account.isFetchedAfterMount && account.isSuccess;
  const destination = account.data ? getPostLoginPath(account.data) : "/login";

  useEffect(() => {
    if (checked && destination !== requiredPath) router.replace(destination);
  }, [checked, destination, requiredPath, router]);

  const profile = checked && destination === requiredPath ? account.data : null;
  return { profile, account };
}
