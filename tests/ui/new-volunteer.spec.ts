import { expect, request as playwrightRequest, test } from "@playwright/test";
import {
  approveLocalApplication,
  createLocalAccount,
  openLocalAccountSwitcher,
} from "../helpers/local-account";

test("organizers end and restart someone's new volunteer status from a roster and their profile", async ({
  page,
  baseURL,
}, testInfo) => {
  test.skip(!baseURL?.startsWith("http://localhost:"));
  test.setTimeout(60_000);
  await page.goto("/volunteer");
  await (
    await openLocalAccountSwitcher(page)
  )
    .locator('[data-switch-user="local-fixture-user-robin"]')
    .click();
  await expect(page.locator("[data-event-list]")).toBeVisible();
  const visitor = await playwrightRequest.newContext({ baseURL });
  const volunteer = await createLocalAccount(visitor, baseURL!);
  // The profile has nothing to change before the application is approved.
  await page.goto(`/volunteers/${volunteer.id}`);
  await expect(page.locator("[data-volunteer-profile]")).toBeVisible();
  await expect(page.locator("[data-new-volunteer]")).toHaveCount(0);
  const naloxone = await visitor.post("/api/v1/account/naloxone", {
    headers: { origin: baseURL! },
    data: { userId: volunteer.id, completed: true },
  });
  expect(naloxone.status(), await naloxone.text()).toBe(200);
  await visitor.dispose();
  await approveLocalApplication(page.request, baseURL!, volunteer.id);
  const post = async (data: object) => {
    const response = await page.request.post("/api/v1/events/action", {
      headers: { origin: baseURL! },
      data,
    });
    expect(response.status(), await response.text()).toBe(200);
  };
  const meetingPoint = `New volunteer ${crypto.randomUUID()}`;
  await post({
    action: "save",
    event: {
      startsAt: new Date(Date.now() + 86_400_000).toISOString(),
      meetingPoint,
      meetingPointUrl: "",
      spots: 8,
      open: true,
      hidden: false,
    },
  });
  await page.goto("/events");
  const card = page
    .locator("[data-live-event]")
    .filter({ hasText: meetingPoint });
  await post({
    action: "add-volunteers",
    id: await card.getAttribute("data-live-event"),
    volunteers: [
      { userId: volunteer.id },
      { name: "Typed Person", medic: false, newVolunteer: true },
    ],
  });

  for (const width of [320, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/events");
    await card.locator(".volunteer-roster > summary").click();
    const row = card.locator(".event-roster-row").filter({
      has: page.locator(`a[href="/volunteers/${volunteer.id}"]`),
    });
    await expect(row.locator(".attendee-new-volunteer")).toHaveCSS(
      "color",
      "rgb(65, 105, 225)",
    );
    // A typed name has no account to change.
    await expect(card.locator("[data-new-volunteer]")).toHaveCount(1);
    await row.locator("[data-signup-menu-trigger]").click();
    const option = row.getByRole("menuitem", {
      name: "Mark as OG volunteer",
      exact: true,
    });
    await expect(option).toBeVisible();
    await page.screenshot({
      path: testInfo.outputPath(`roster-menu-${width}.png`),
    });
    await option.click();
    await expect(row.locator(".attendee-new-volunteer")).toHaveCount(0);
    await expect(card.locator(".volunteer-roster")).toHaveAttribute("open", "");
    await row.locator("[data-signup-menu-trigger]").click();
    await expect(option).toHaveCount(0);
    await expect(
      row.getByRole("menuitem", { name: "Remove volunteer", exact: true }),
    ).toBeVisible();

    await page.goto(`/volunteers/${volunteer.id}`);
    const button = page.locator("[data-new-volunteer] button");
    await expect(button).toHaveText("Mark as new volunteer");
    await expect(button).toBeEnabled();
    await button.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`profile-${width}.png`),
    });
    await button.click();
    await expect(button).toHaveText("Mark as OG volunteer");
    await expect(button).toBeFocused();
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth),
    ).toBe(width);
  }
});

test("an applicant's profile keeps its application steps readable at every width", async ({
  page,
  browser,
  baseURL,
}) => {
  test.skip(!baseURL?.startsWith("http://localhost:"));
  await page.goto("/volunteer");
  await (
    await openLocalAccountSwitcher(page)
  )
    .locator('[data-switch-user="local-fixture-user-robin"]')
    .click();
  await expect(page.locator("[data-event-list]")).toBeVisible();
  const applicantContext = await browser.newContext();
  try {
    const applicant = await createLocalAccount(
      applicantContext.request,
      baseURL!,
    );
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(`/volunteers/${applicant.id}`);
      const application = page.locator(
        '[data-volunteer-profile-panel="application"]',
      );
      await expect(
        application.locator(".application-progress-mini-title"),
      ).toHaveText(["Application form", "Naloxone 101", "Application review"]);
      await expect(application.locator("form, details, button")).toHaveCount(0);
      await expect(
        application.getByRole("link", {
          name: "View application",
          exact: true,
        }),
      ).toHaveAttribute("href", `/applications/${applicant.id}`);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width);
    }
  } finally {
    await applicantContext.close();
  }
});
