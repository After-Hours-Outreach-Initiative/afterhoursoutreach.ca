import { expect, test } from "@playwright/test";
import { openLocalAccountSwitcher } from "../helpers/local-account";
import { fillDateInput } from "../helpers/date-input";

test("organizers share the event calendar and cards with role-gated controls", async ({
  page,
}) => {
  await page.goto("/volunteer");
  await (
    await openLocalAccountSwitcher(page)
  )
    .locator('[data-switch-user="local-fixture-user-robin"]')
    .click();
  await expect(page.locator("[data-event-list]")).toBeVisible();
  await page.goto("/events?occurrence=local-fixture-event-orientation");
  await expect(page.locator("[data-event-view-link]")).toHaveCount(0);
  await expect(
    page.getByText("Upcoming events and series", { exact: true }),
  ).toHaveCount(0);
  await expect(page.locator("[data-event-calendar]")).toBeVisible();
  expect(
    await page.locator("[data-event-list] > [data-live-event]").count(),
  ).toBeGreaterThan(0);
  await expect(
    page.locator('[data-show-dialog="event-editor-new"]'),
  ).toBeVisible();
  await expect(
    page
      .locator('[data-live-event="local-fixture-event-orientation"]')
      .getByRole("button", { name: "Register", exact: true }),
  ).toBeVisible();
  expect(new URL(page.url()).searchParams.get("occurrence")).toBe(
    "local-fixture-event-orientation",
  );
  // Old volunteer-view links cannot hide organizer capabilities anymore.
  await page.goto("/events?view=volunteer&type=orientation");
  await expect(
    page.locator('[data-show-dialog="event-editor-new"]'),
  ).toBeVisible();
  await expect(page.getByRole("group", { name: "Filter events" })).toHaveCount(
    0,
  );
  await expect(
    page.locator("[data-event-list] > [data-live-event][hidden]"),
  ).toHaveCount(0);
  await (
    await openLocalAccountSwitcher(page)
  )
    .locator('[data-switch-user="local-fixture-user-dana"]')
    .click();
  await expect(page.locator("[data-event-browser]")).toHaveAttribute(
    "data-event-view",
    "volunteer",
  );
  await expect(page.locator("[data-event-calendar]")).toBeVisible();
  await expect(
    page.locator("[data-event-save], [data-manage-signup]"),
  ).toHaveCount(0);
  expect((await page.request.get("/events?view=organizer")).status()).toBe(403);
  await expect(page.locator('a[href^="/manage"]')).toHaveCount(0);
});

test("meeting and volunteer-limit defaults are submitted without replacing drafts or saved values", async ({
  page,
}) => {
  await page.goto("/volunteer");
  const profiles = await openLocalAccountSwitcher(page);
  await profiles
    .locator('[data-switch-user="local-fixture-user-robin"]')
    .click();
  // Switching reloads the page; its script must be ready before Create works.
  await page.waitForURL(/\/events$/);
  const create = page.locator('[data-show-dialog="event-editor-new"]');
  await create.click();
  const dialog = page.getByRole("dialog", {
    name: "Create event",
    exact: true,
  });
  const form = dialog.locator("[data-event-save]");
  const meeting = form.getByLabel("Meeting point", { exact: true });
  const map = form.getByLabel("Map link (optional)");
  const defaults = {
    meetingPoint: "Lord Strathcona Elementary",
    meetingPointUrl: "https://maps.app.goo.gl/4ommJyZFCRJRGf9F9",
    minMedicSpots: 2,
    minNewVolunteerSpots: 2,
    maxNewVolunteers: 4,
  };
  await expect(meeting).toHaveValue(defaults.meetingPoint);
  await expect(map).toHaveValue(defaults.meetingPointUrl);
  await fillDateInput(form, "startsAt", "2030-07-01T21:00");
  await page.route("**/api/v1/events/action", (route) =>
    route.fulfill({
      status: 503,
      json: { message: "Request inspected without saving." },
    }),
  );
  const submit = async () => {
    const request = page.waitForRequest("**/api/v1/events/action");
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    const body = (await request).postDataJSON();
    await expect(form.locator("[data-form-message]")).toHaveText(
      "Request inspected without saving.",
    );
    await expect(
      dialog.getByRole("button", { name: "Create", exact: true }),
    ).toBeEnabled();
    return body;
  };
  expect(await submit()).toMatchObject({
    action: "save",
    event: { ...defaults, startsAt: "2030-07-02T04:00:00.000Z" },
  });
  await form.getByLabel("Recurring patrol", { exact: true }).check();
  expect(await submit()).toMatchObject({
    action: "save-series",
    series: { ...defaults, firstDate: "2030-07-01", localTime: "21:00" },
  });

  await meeting.fill("Custom meeting point");
  await map.fill("");
  await form.getByLabel("Minimum medic spots", { exact: true }).fill("3");
  // New events include orientation by default; patrols hide its limits.
  await form
    .getByRole("group", { name: "Event type" })
    .getByText("Patrol", { exact: true })
    .click();
  await expect(
    form.getByLabel("Minimum new volunteer spots", { exact: true }),
  ).toBeHidden();
  await expect(
    form.getByLabel("Maximum new volunteers", { exact: true }),
  ).toBeHidden();
  await form
    .getByRole("group", { name: "Event type" })
    .getByText("Orientation + Patrol", { exact: true })
    .click();
  await form
    .getByLabel("Minimum new volunteer spots", { exact: true })
    .fill("1");
  await form.getByLabel("Maximum new volunteers", { exact: true }).fill("2");
  await expect(
    form.getByLabel("Volunteer spots", { exact: true }),
  ).toHaveAttribute("min", "4");
  await page.keyboard.press("Escape");
  await create.click();
  await expect(meeting).toHaveValue("Custom meeting point");
  await expect(map).toHaveValue("");
  expect(await submit()).toMatchObject({
    action: "save-series",
    series: {
      meetingPoint: "Custom meeting point",
      meetingPointUrl: "",
      minMedicSpots: 3,
      minNewVolunteerSpots: 1,
      maxNewVolunteers: 2,
    },
  });
  await form.evaluate((element: HTMLFormElement) => element.reset());
  await expect(meeting).toHaveValue(defaults.meetingPoint);
  await expect(map).toHaveValue(defaults.meetingPointUrl);
  await page.keyboard.press("Escape");

  for (const [id, point, url] of [
    ["orientation", "Strathcona Community Centre", ""],
    [
      "patrol",
      "Lord Strathcona Elementary School",
      "https://maps.app.goo.gl/y4huzDbXZ7eDmgiv5",
    ],
  ]) {
    const card = page.locator(`[data-live-event="local-fixture-event-${id}"]`);
    await card.getByRole("button", { name: "Edit", exact: true }).click();
    const edit = card.getByRole("dialog", { name: "Edit event", exact: true });
    const editMeeting = edit.getByLabel("Meeting point", { exact: true });
    const editMap = edit.getByLabel("Map link (optional)");
    await expect(editMeeting).toHaveValue(point);
    await expect(editMap).toHaveValue(url);
    await editMeeting.fill("");
    await editMap.fill("");
    await edit
      .getByRole("group", { name: "Event type" })
      .getByText("Orientation + Patrol", { exact: true })
      .click();
    await expect(editMeeting).toHaveValue("");
    await expect(editMap).toHaveValue("");
    await edit
      .locator("[data-event-save]")
      .evaluate((element: HTMLFormElement) => element.reset());
    await expect(editMeeting).toHaveValue(point);
    await expect(editMap).toHaveValue(url);
    await page.keyboard.press("Escape");
    await expect(edit).toBeHidden();
  }
});
