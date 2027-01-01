import { expect, test } from "@playwright/test";
import {
  createLocalAccount,
  signInLocalAuthenticatorAccount,
} from "../helpers/local-account";

test.beforeEach(async ({ page, baseURL }) => {
  test.skip(
    !baseURL?.startsWith("http://localhost:"),
    "Requires local development",
  );
  const ip = crypto.getRandomValues(new Uint8Array(2));
  await page.setExtraHTTPHeaders({
    "cf-connecting-ip": `198.18.${ip[0]}.${ip[1]}`,
  });
});

test("authenticator settings are hidden and setup is unavailable", async ({
  page,
  baseURL,
}) => {
  await createLocalAccount(page.request, baseURL!);
  await page.goto("/volunteer/account");
  await expect(
    page.getByRole("heading", { name: "Account settings" }),
  ).toBeVisible();
  await expect(page.getByText("Two-factor authentication")).toHaveCount(0);
  const enabled = await page.request.post("/api/v1/auth/two-factor/enable", {
    headers: { origin: baseURL! },
    data: { method: "totp" },
  });
  expect(enabled.status()).toBe(404);
  const confirmed = await page.request.post(
    "/api/v1/auth/two-factor/verify-totp",
    {
      headers: { origin: baseURL! },
      data: { code: "123456" },
    },
  );
  expect(confirmed.status()).toBe(403);
});

test("existing authenticators stay enabled while setup is unavailable", async ({
  page,
  baseURL,
}) => {
  const user = await signInLocalAuthenticatorAccount(page.request, baseURL!);
  await page.goto("/volunteer/account");
  const settings = page.locator("[data-factor-settings]");
  await expect(settings).toContainText(
    "Your authenticator is enabled. It is required each time you sign in.",
  );
  await expect(settings.locator("form, button, input, summary")).toHaveCount(0);
  const current = await page.request.get("/api/v1/auth/get-session");
  const session = await current.json();
  expect(session.user.id).toBe(user.id);
  expect(session.user.twoFactorEnabled).toBe(true);
  expect(session.session.twoFactorVerified).toBe(true);
});
