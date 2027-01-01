import { expect, test } from "@playwright/test";

test("the landing page connects to the account layouts", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Make time for what matters." })).toBeVisible();
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Features" }).click();
  await expect(page).toHaveURL(/#features$/);
  await expect(page.getByRole("heading", { name: "Keep the chat with the event" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Meet in the right place" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "A little help bringing your plans to life." })).toBeVisible();
  await page.getByRole("navigation", { name: "Account" }).getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
  await page.getByRole("link", { name: "Create an account" }).click();
  await expect(page.getByRole("heading", { name: "Create an account" })).toBeVisible();
});

test("the landing page fits a narrow mobile viewport and loads its event photo", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto("/");

  await expect(page.getByRole("heading", { name: "Make time for what matters." })).toBeVisible();
  const photo = page.getByRole("img", { name: "Friends meeting for brunch in a leafy outdoor café" });
  await expect(photo).toBeVisible();
  await expect.poll(() => photo.evaluate((element: HTMLImageElement) => element.naturalWidth)).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});

test("landing content reveals on scroll and stays revealed", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");

  const futureSection = page.locator("#coming-next [data-scroll-reveal]");
  await expect(futureSection).toHaveAttribute("data-scroll-reveal", "pending");
  await expect(futureSection).toHaveCSS("opacity", "0");

  await futureSection.scrollIntoViewIfNeeded();
  await expect(futureSection).toHaveAttribute("data-scroll-reveal", "revealed");
  await expect(futureSection).toHaveCSS("opacity", "1");

  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(futureSection).toHaveAttribute("data-scroll-reveal", "revealed");
});

test("landing content respects reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");

  const futureSection = page.locator("#coming-next [data-scroll-reveal]");
  await expect(futureSection).toHaveAttribute("data-scroll-reveal", "ready");
  await expect(futureSection).toHaveCSS("opacity", "1");
  await expect(futureSection).toHaveCSS("animation-name", "none");
});

test("the dashboard navigation opens and closes on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/calendar");

  await expect(page.getByRole("heading", { name: "Calendar", exact: true })).toBeVisible();
  const nav = page.getByRole("navigation", { name: "Dashboard" });
  await expect(nav).toBeHidden();
  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(nav).toBeVisible();
  await page.getByRole("button", { name: "Close navigation" }).click();
  await expect(nav).toBeHidden();
});

test("the frontend proxy forwards data and keeps authentication cookie paths", async ({ context }) => {
  const health = await context.request.get("/api");
  await expect(health).toBeOK();
  expect(await health.text()).toBe("API fixture ready");

  const anonymousAccount = await context.request.get("/api/users/me");
  expect(anonymousAccount.status()).toBe(401);
  expect((await context.request.post("/auth/refresh")).status()).toBe(401);

  const rejected = await context.request.post("/auth/login", {
    data: { email: "fixture@example.com", password: "incorrect" },
  });
  expect(rejected.status()).toBe(401);
  expect(await rejected.json()).toEqual({ message: "Invalid email or password" });

  const login = await context.request.post("/auth/login", {
    data: { email: "fixture@example.com", password: "fixture-password" },
  });
  await expect(login).toBeOK();
  expect(await login.json()).toMatchObject({
    id: "fixture-user",
    email: "fixture@example.com",
    username: null,
    emailVerified: true,
    onboardingRequired: true,
  });
  await context.clearCookies({ name: "access_token" });
  expect((await context.request.get("/api/users/me")).status()).toBe(401);
  const refresh = await context.request.post("/auth/refresh");
  await expect(refresh).toBeOK();
  expect(await refresh.json()).toEqual({ token: "fixture-renewed-access-token" });

  const account = await context.request.get("/api/users/me");
  await expect(account).toBeOK();
  expect(await account.json()).toEqual({
    id: "fixture-user",
    fullName: "Fixture User",
    email: "fixture@example.com",
    username: null,
    emailVerified: true,
    onboardingRequired: true,
  });
  expect(account.headers()["x-fixture-has-refresh-cookie"]).toBe("false");

  const logout = await context.request.post("/auth/logout");
  expect(logout.status()).toBe(204);
  expect(await logout.text()).toBe("");
  expect((await context.request.get("/api/users/me")).status()).toBe(401);
  expect((await context.request.post("/auth/refresh")).status()).toBe(401);
});
