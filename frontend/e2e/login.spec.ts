import { expect, test } from "@playwright/test";

test("validates the login form locally and lets the user correct a rejected password", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const requests: string[] = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/auth/login")) requests.push(request.method());
  });
  await page.goto("/login");
  const email = page.getByLabel("Email address");
  const password = page.getByLabel("Password", { exact: true });
  const submit = page.getByRole("button", { name: "Sign in", exact: true });

  await email.fill("invalid");
  await submit.click();
  await expect(page.getByText("Enter a valid email address")).toBeVisible();
  await expect(page.getByText("Enter your password")).toBeVisible();
  expect(requests).toHaveLength(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  await email.fill("FIXTURE@EXAMPLE.COM");
  await password.fill("incorrect");
  await page.getByRole("button", { name: "Show password" }).click();
  await expect(password).toHaveAttribute("type", "text");
  await page.getByRole("button", { name: "Hide password" }).click();
  await expect(password).toHaveAttribute("type", "password");
  await submit.click();
  const loginError = page.getByRole("alert").filter({ hasText: "Invalid email or password" });
  await expect(loginError).toBeVisible();
  await expect(submit).toBeEnabled();
  expect(requests).toEqual(["POST"]);

  await password.fill("fixture-password");
  await expect(loginError).toHaveCount(0);
  await password.press("Enter");
  await expect(page).toHaveURL(/\/setup-username$/);
  await expect(page.getByRole("heading", { name: "Choose a username" })).toBeVisible();
  await page.reload();
  await expect(page.getByText("fixture@example.com")).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("button", { name: "Sign in" })).toBeEnabled();
});

test("disables submission during login and navigates a ready account to the calendar", async ({ page }) => {
  const response = Promise.withResolvers<void>();
  await page.route("**/auth/login", async (route) => {
    await response.promise;
    await route.fulfill({
      json: {
        id: "user-1",
        fullName: "Test User",
        email: "adi@example.com",
        username: "adi",
        emailVerified: true,
        onboardingRequired: false,
        token: "fixture-access-token",
      },
    });
  });
  await page.goto("/login");
  await page.getByLabel("Email address").fill("adi@example.com");
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  try {
    await expect(page.getByRole("button", { name: "Signing in…" })).toBeDisabled();
  } finally {
    response.resolve();
  }
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(page.getByRole("heading", { name: "Calendar", exact: true })).toBeVisible();
});

test("asks for email verification before username setup when both are required", async ({ page }) => {
  const profile = {
    id: "user-2",
    fullName: "Test User",
    email: "adi@example.com",
    username: null,
    emailVerified: false,
    onboardingRequired: true,
  };
  await page.route("**/auth/login", (route) => route.fulfill({ json: { ...profile, token: "fixture-access-token" } }));
  await page.route("**/api/users/me", (route) => route.fulfill({ json: profile }));
  await page.goto("/login");
  await page.getByLabel("Email address").fill(profile.email);
  await page.getByLabel("Password", { exact: true }).fill("example-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/verify-email$/);
  await expect(page.getByRole("heading", { name: "Verify your email" })).toBeVisible();
});
