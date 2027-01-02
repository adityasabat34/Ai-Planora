import { expect, test, type BrowserContext, type Page } from "@playwright/test";

async function signIn(context: BrowserContext, email = "ready@example.com") {
  const response = await context.request.post("/auth/login", {
    data: { email, password: "fixture-password" },
  });
  await expect(response).toBeOK();
}

function calendar(page: Page) {
  return page.getByRole("heading", { name: "Calendar", exact: true });
}

test("a signed-out visitor cannot open the calendar", async ({ page }) => {
  await page.goto("/calendar");
  await expect(page).toHaveURL(/\/login$/);
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await expect(calendar(page)).toHaveCount(0);
});

test("an incomplete account must finish username setup", async ({ context, page }) => {
  await signIn(context, "fixture@example.com");
  await page.goto("/calendar");
  await expect(page).toHaveURL(/\/setup-username$/);
  await expect(page.getByLabel("Username")).toBeVisible();
  await expect(calendar(page)).toHaveCount(0);
});

test("email verification takes priority over username setup on direct visits", async ({ page }) => {
  await page.route("**/api/users/me", (route) => route.fulfill({
    json: {
      id: "unverified",
      fullName: "Test User",
      email: "unverified@example.com",
      username: null,
      emailVerified: false,
      onboardingRequired: true,
    },
  }));
  await page.goto("/calendar");
  await expect(page).toHaveURL(/\/verify-email$/);
  await expect(page.getByRole("heading", { name: "Verify your email" })).toBeVisible();
  await expect(calendar(page)).toHaveCount(0);
});

test("a temporary account lookup failure offers a retry without showing the dashboard", async ({ context, page }) => {
  await signIn(context);
  await page.route("**/api/users/me", (route) => route.fulfill({ status: 503 }), { times: 1 });
  await page.goto("/calendar");
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("We couldn’t load your account.");
  await expect(calendar(page)).toHaveCount(0);
  await expect(page.getByRole("navigation", { name: "Dashboard" })).toHaveCount(0);
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(calendar(page)).toBeVisible();
});

test("sign-out waits for success, allows retry and blocks a return to the calendar", async ({ context, page }) => {
  await signIn(context);
  await page.goto("/calendar");
  await expect(calendar(page)).toBeVisible();
  const response = Promise.withResolvers<void>();
  await page.route("**/auth/logout", async (route) => {
    await response.promise;
    await route.fulfill({ status: 503 });
  }, { times: 1 });
  const signOut = page.getByRole("button", { name: "Sign out" });
  await signOut.click();
  try {
    await expect(page.getByRole("button", { name: "Signing out…" })).toBeDisabled();
  } finally {
    response.resolve();
  }
  await expect(page.getByRole("complementary").getByRole("alert")).toContainText("Sign-out failed");
  await expect(calendar(page)).toBeVisible();
  await signOut.click();
  await expect(page).toHaveURL(/\/login$/);
  await expect(calendar(page)).toHaveCount(0);
  expect((await context.request.get("/api/users/me")).status()).toBe(401);
  expect((await context.request.post("/auth/refresh")).status()).toBe(401);
  await page.goto("/calendar");
  await expect(page).toHaveURL(/\/login$/);
});

test("the mobile menu opens, closes and lets the user sign out", async ({ context, page }) => {
  await page.setViewportSize({ width: 320, height: 720 });
  await signIn(context);
  await page.goto("/calendar");
  await expect(calendar(page)).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Dashboard" });
  const open = page.getByRole("button", { name: "Open navigation" });
  await expect(nav).toBeHidden();
  await open.click();
  await expect(nav).toBeVisible();
  await page.getByRole("button", { name: "Close navigation" }).click();
  await expect(nav).toBeHidden();
  await open.click();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  await page.getByLabel("Email address").fill("ready@example.com");
  await page.getByLabel("Password", { exact: true }).fill("fixture-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(calendar(page)).toBeVisible();
  await expect(nav).toBeHidden();
});

test("the calendar recovers an expired access cookie and redirects when refresh expires", async ({ context, page }) => {
  await signIn(context);
  await context.clearCookies({ name: "access_token" });
  const refresh = page.waitForResponse("**/auth/refresh");
  await page.goto("/calendar");
  expect((await refresh).status()).toBe(200);
  await expect(calendar(page)).toBeVisible();

  await context.clearCookies();
  const expired = page.waitForResponse("**/auth/refresh");
  // Returning to a visible tab triggers TanStack Query's session recheck.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  expect((await expired).status()).toBe(401);
  await expect(page).toHaveURL(/\/login$/);
  await expect(calendar(page)).toHaveCount(0);
});
