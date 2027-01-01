import { expect, test } from "@playwright/test";
import {
  approveLocalApplication,
  createLocalAccount,
  signInLocalAuthenticatorAccount,
} from "../helpers/local-account";
import { makeWaitingRequest } from "../helpers/pending-action";

test("a team lead takes attendance and opens an emergency contact", async ({
  page,
  browser,
  baseURL,
}, testInfo) => {
  test.skip(!baseURL?.startsWith("http://localhost:"));
  test.setTimeout(90_000);
  await signInLocalAuthenticatorAccount(page.request, baseURL!);
  const leadContext = await browser.newContext({ baseURL });
  const memberContext = await browser.newContext({ baseURL });
  try {
    const people = [];
    for (const { request } of [leadContext, memberContext]) {
      const person = await createLocalAccount(request, baseURL!);
      const naloxone = await request.post("/api/v1/account/naloxone", {
        headers: { origin: baseURL! },
        data: { userId: person.id, completed: true },
      });
      expect(naloxone.status(), await naloxone.text()).toBe(200);
      await approveLocalApplication(page.request, baseURL!, person.id);
      people.push(person);
    }
    const [lead, member] = people;
    const post = async (path: string, data: object) => {
      const response = await makeWaitingRequest(
        page.request,
        baseURL!,
        await page.request.post(path, { headers: { origin: baseURL! }, data }),
      );
      expect(response.status(), await response.text()).toBe(200);
    };

    // Roles are ticked together and saved once.
    await page.goto(`/volunteers/${lead.id}`);
    const roles = page.locator("[data-organizer-role]");
    const teamLead = roles.getByRole("checkbox", {
      name: "Team lead",
      exact: true,
    });
    await expect(teamLead).toBeEnabled();
    await expect(teamLead).toHaveAccessibleDescription(
      "Takes attendance, records kits, and sees emergency contacts on their patrols.",
    );
    for (const width of [1280, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await roles.scrollIntoViewIfNeeded();
      await page.screenshot({
        path: testInfo.outputPath(`roles-${width}.png`),
      });
    }
    await post("/api/v1/organizer/action", {
      action: "roles",
      userId: lead.id,
      roles: {
        director: false,
        developer: false,
        teamLead: true,
        operations: true,
      },
      previous: {
        director: false,
        developer: false,
        teamLead: false,
        operations: false,
      },
    });

    const meetingPoint = `Lead ${crypto.randomUUID()}`;
    await post("/api/v1/events/action", {
      action: "save",
      event: {
        startsAt: new Date(Date.now() + 7_200_000).toISOString(),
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
    await post("/api/v1/events/action", {
      action: "add-volunteers",
      id: await card.getAttribute("data-live-event"),
      volunteers: [{ userId: lead.id }, { userId: member.id }],
    });
    await page.goto("/events");
    await card.locator(".event-roster > summary").click();
    await expect(
      card.locator('.event-roster [data-volunteer-role="team-lead"]'),
    ).toHaveCount(1);
    for (const width of [320, 1280]) {
      await page.setViewportSize({ width, height: 1000 });
      await card.screenshot({
        path: testInfo.outputPath(`director-card-${width}.png`),
      });
    }

    const leadPage = await leadContext.newPage();
    for (const width of [1280, 320]) {
      await leadPage.setViewportSize({ width, height: 1000 });
      await leadPage.goto("/events");
      const led = leadPage
        .locator("[data-live-event]")
        .filter({ hasText: meetingPoint });
      const roster = led.locator("[data-lead-roster]");
      await roster.locator("summary").click();
      const row = roster.locator(".lead-roster-row").nth(1);
      const attendance = row.getByRole("combobox");
      const value = width === 1280 ? "true" : "false";
      await attendance.selectOption(value);
      await expect(attendance).toHaveAttribute("data-attended", value);
      await expect(roster).toHaveAttribute("open", "");
      await expect(
        led.getByRole("button", { name: /naloxone kits/i }),
      ).toBeVisible();
      // Director tools stay out of reach.
      await expect(led.locator("[data-signup-menu-trigger]")).toHaveCount(0);
      await expect(led.locator('a[href^="/volunteers/"]')).toHaveCount(0);
      await led.screenshot({
        path: testInfo.outputPath(`lead-card-${width}.png`),
      });
      expect(
        await leadPage.evaluate(() => document.documentElement.scrollWidth),
      ).toBe(width);

      const open = row.getByRole("button", { name: /^Emergency contact/ });
      await open.click();
      const dialog = leadPage.getByRole("dialog", {
        name: "Emergency contact",
      });
      await expect(dialog.locator("[data-contact-phone]")).toHaveAttribute(
        "href",
        /^tel:\+?\d+$/,
      );
      await leadPage.screenshot({
        path: testInfo.outputPath(`contact-${width}.png`),
      });
      await dialog.locator(".dialog-footer button").click();
      await expect(dialog).toBeHidden();
      // Nothing stays in the page after closing.
      await expect(
        leadPage.locator("[data-contact-phone]").first(),
      ).toBeEmpty();
      await expect(open).toBeFocused();
    }

    const memberPage = await memberContext.newPage();
    await memberPage.goto("/events");
    const seen = memberPage
      .locator("[data-live-event]")
      .filter({ hasText: meetingPoint });
    await expect(seen).toBeVisible();
    await expect(
      seen.locator("[data-lead-roster], [data-emergency-contact]"),
    ).toHaveCount(0);

    // Viewing as the lead shows their page without the working roster.
    const viewed = await page.request.post("/api/v1/account/view-as", {
      headers: { origin: baseURL! },
      data: { view: `person:${lead.id}` },
    });
    expect(viewed.status(), await viewed.text()).toBe(200);
    await page.goto("/events");
    await expect(page.locator("[data-view-as-banner]")).toBeVisible();
    await expect(card).toBeVisible();
    await expect(
      card.locator("[data-lead-roster], [data-emergency-contact]"),
    ).toHaveCount(0);
  } finally {
    await leadContext.close();
    await memberContext.close();
  }
});
