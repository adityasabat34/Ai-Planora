import { expect, test, type Page } from "@playwright/test";
import type { AccountProfile } from "@/features/account/schemas/account-profile.schema";

const profile = {
  id: "new-user",
  fullName: "Adi Test",
  email: "adi@example.com",
  username: null,
  emailVerified: true,
  onboardingRequired: true,
};

async function fillDetails(page: Page) {
  await page.getByLabel("Full name").fill("  Adi Test  ");
  await page.getByLabel("Email address").fill("ADI@EXAMPLE.COM");
  await page.getByLabel("Password", { exact: true }).fill("example-password");
}

test("validates both steps and registers with the code sent to the entered address", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const requests: unknown[] = [];
  await page.route("**/auth/email-verifications", (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: { expiresAt: new Date(Date.now() + 900_000).toISOString() } });
  });
  await page.route("**/auth/register", (route) => {
    const body = route.request().postDataJSON();
    requests.push(body);
    if (body.code !== "012345") {
      return route.fulfill({ status: 401, json: { message: "Invalid or expired email verification code" } });
    }
    return route.fulfill({ status: 201, json: { ...profile, token: "fixture-access-token" } });
  });
  await page.route("**/api/users/me", (route) => route.fulfill({ json: profile }));
  await page.goto("/register");
  const sendCode = page.getByRole("button", { name: "Send verification code" });
  await sendCode.click();
  await expect(page.getByText("Full name must be between 1 and 100 characters")).toBeVisible();
  await expect(page.getByText("Enter a valid email address")).toBeVisible();
  await expect(page.getByText("Password must be between 7 and 50 characters")).toBeVisible();
  expect(requests).toHaveLength(0);

  await fillDetails(page);
  await sendCode.click();
  const code = page.getByLabel("Verification code");
  await expect(code).toBeFocused();
  await expect(page.getByText(profile.email)).toBeVisible();
  expect(requests).toEqual([{ email: profile.email }]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  const submit = page.getByRole("button", { name: "Create account" });
  await code.fill("123");
  await submit.click();
  await expect(page.getByText("Enter the six-digit verification code")).toBeVisible();
  expect(requests).toHaveLength(1);

  await code.fill("123456");
  await submit.click();
  await expect(page.getByText("Invalid or expired email verification code")).toBeVisible();
  await code.fill("012345");
  await code.press("Enter");
  await expect(page).toHaveURL(/\/setup-username$/);
  await expect(page.getByRole("heading", { name: "Choose a username" })).toBeVisible();
  await expect(page.getByLabel("Username")).toBeVisible();
  expect(requests[2]).toEqual({
    fullName: profile.fullName,
    email: profile.email,
    password: "example-password",
    code: "012345",
  });
});

test("username setup handles a name claimed during submission and opens the calendar", async ({ page }) => {
  const checks: string[] = [];
  const saves: unknown[] = [];
  let account: AccountProfile = profile;
  await page.route("**/api/users/me", (route) => route.fulfill({ json: account }));
  await page.route("**/api/users/username-availability?*", (route) => {
    const username = new URL(route.request().url()).searchParams.get("username")!;
    checks.push(username);
    return route.fulfill({ json: { username, available: username !== "taken" } });
  });
  await page.route("**/api/users/me/username", (route) => {
    expect(route.request().method()).toBe("PUT");
    const body = route.request().postDataJSON();
    saves.push(body);
    if (body.username === "claimed") {
      return route.fulfill({ status: 409, json: { message: "Username is already in use" } });
    }
    account = { ...profile, username: body.username, onboardingRequired: false };
    return route.fulfill({ json: account });
  });

  await page.goto("/setup-username");
  const input = page.getByLabel("Username");
  const submit = page.getByRole("button", { name: "Save username" });
  const error = page.locator("form").getByRole("alert");
  await input.fill("a!");
  await expect(error).toHaveText("Use 3–30 letters, numbers, or underscores.");
  await expect(submit).toBeDisabled();
  await input.fill("taken");
  await expect(error).toHaveText("This username is taken. Try another.");
  await expect(submit).toBeDisabled();

  await input.fill("claimed");
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(error).toHaveText("This username is taken. Try another.");
  await expect(submit).toBeDisabled();
  await input.fill("  New_User  ");
  await expect(page.getByText("new_user is available")).toBeVisible();
  await input.press("Enter");
  await expect(page).toHaveURL(/\/calendar$/);
  await expect(page.getByRole("heading", { name: "Calendar", exact: true })).toBeVisible();
  expect(checks).toEqual(["taken", "claimed", "new_user"]);
  expect(saves).toEqual([{ username: "claimed" }, { username: "new_user" }]);
});

test("keeps the details after a delivery error and lets the user change the address", async ({ page }) => {
  const recipients: string[] = [];
  await page.route("**/auth/email-verifications", (route) => {
    recipients.push(route.request().postDataJSON().email);
    if (recipients.length === 1) {
      return route.fulfill({ status: 429, json: { message: "Too many email verification requests. Try again later" } });
    }
    return route.fulfill({ status: 202, json: { expiresAt: new Date(Date.now() + 900_000).toISOString() } });
  });
  await page.goto("/register");
  await fillDetails(page);
  const sendCode = page.getByRole("button", { name: "Send verification code" });
  await sendCode.click();
  await expect(page.getByText("Too many email verification requests. Try again later")).toBeVisible();
  await expect(page.getByLabel("Email address")).toHaveValue("ADI@EXAMPLE.COM");
  await sendCode.click();
  await page.getByLabel("Verification code").fill("012345");
  await page.getByRole("button", { name: "Edit details" }).click();
  await expect(page.getByLabel("Full name")).toHaveValue("  Adi Test  ");
  await expect(page.getByLabel("Password", { exact: true })).toHaveValue("example-password");
  await page.getByLabel("Email address").fill("other@example.com");
  await sendCode.click();
  await expect(page.getByText("other@example.com")).toBeVisible();
  await expect(page.getByLabel("Verification code")).toHaveValue("");
  expect(recipients).toEqual([profile.email, profile.email, "other@example.com"]);
});

test("allows resending after the cooldown and clears the previous code", async ({ page }) => {
  await page.clock.install();
  let emailRequests = 0;
  await page.route("**/auth/email-verifications", (route) => {
    emailRequests++;
    return route.fulfill({ status: 202, json: { expiresAt: new Date(Date.now() + 900_000).toISOString() } });
  });
  await page.goto("/register");
  await fillDetails(page);
  await page.getByRole("button", { name: "Send verification code" }).click();
  const code = page.getByLabel("Verification code");
  await code.fill("012345");
  const resend = page.getByRole("button", { name: /^Resend/ });
  await expect(resend).toBeDisabled();
  await page.clock.fastForward(61_000);
  await expect(resend).toBeEnabled();
  await resend.click();
  await expect(code).toHaveValue("");
  await expect(resend).toBeDisabled();
  expect(emailRequests).toBe(2);
});
