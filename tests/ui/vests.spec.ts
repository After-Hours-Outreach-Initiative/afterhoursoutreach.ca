import { expect, test } from "@playwright/test";
import {
  approveLocalApplication,
  createLocalAccount,
  signInLocalAuthenticatorAccount,
} from "../helpers/local-account";

test("a volunteer asks about a vest and a director records that they have one", async ({
  page,
  browser,
  baseURL,
}) => {
  test.skip(!baseURL?.startsWith("http://localhost:"));
  test.setTimeout(60_000);
  await signInLocalAuthenticatorAccount(page.request, baseURL!);
  const context = await browser.newContext({ baseURL });
  try {
    const person = await createLocalAccount(context.request, baseURL!);
    const headers = { origin: baseURL! };
    const naloxone = await context.request.post("/api/v1/account/naloxone", {
      headers,
      data: { userId: person.id, completed: true },
    });
    expect(naloxone.status(), await naloxone.text()).toBe(200);
    await approveLocalApplication(page.request, baseURL!, person.id);

    const volunteer = await context.newPage();
    await volunteer.setViewportSize({ width: 320, height: 800 });
    await volunteer.goto("/volunteer/account");
    const panel = volunteer.locator("[data-vest-interest]");
    const interested = panel.getByRole("button", { name: "I'm interested" });
    const remove = panel.getByRole("button", { name: "Remove" });
    // While some are on hand, there is nothing to sign up for.
    await panel.locator("summary").click();
    await expect(panel).toContainText(/\d+ available now/);
    await expect(interested).toHaveCount(0);
    await page.goto("/volunteers");
    const vests = page.locator("[data-vest-panel]");
    await vests.locator("summary").click();
    await vests.getByLabel("On hand to sell").fill("0");
    await vests.getByRole("button", { name: "Save" }).click();
    await expect(vests).toContainText("Vests saved.");
    await volunteer.reload();
    await panel.locator("summary").click();
    await expect(panel).not.toContainText("available now");
    await interested.click();
    await expect(remove).toBeFocused();
    await expect(panel.getByText("Click below")).toBeHidden();
    await expect(panel).toContainText(/Interested since \w+\.? \d+, \d{4}/);
    expect(
      await volunteer.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(320);
    await remove.click();
    await expect(interested).toBeFocused();
    await interested.click();
    await expect(remove).toBeVisible();

    await page.goto("/volunteers");
    await vests.locator("summary").click();
    await vests.locator(`a[href^="/volunteers/${person.id}"]`).click();
    const controls = page.locator("[data-vest-controls]");
    await expect(controls).toContainText("Interested in a vest since");
    await controls
      .getByRole("button", { name: "Mark as having own vest" })
      .click();
    await expect(
      controls.getByRole("button", { name: "Unmark as having own vest" }),
    ).toBeFocused();
    await expect(controls).not.toContainText("Interested in a vest since");
    await expect(
      page.locator('.person-heading [data-volunteer-role="own-vest"]'),
    ).toBeVisible();

    await volunteer.reload();
    await expect(volunteer.locator("#account-settings-heading")).toBeVisible();
    await expect(panel).toHaveCount(0);
  } finally {
    await context.close();
  }
});
