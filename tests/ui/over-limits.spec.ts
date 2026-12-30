import { expect, test } from "@playwright/test";
import { openLocalAccountSwitcher } from "../helpers/local-account";

test("adding or moving someone past an upcoming patrol's spots asks first", async ({
  page,
  baseURL,
}) => {
  test.skip(
    !baseURL?.startsWith("http://localhost:"),
    "Local D1 development only",
  );
  test.setTimeout(60_000);
  await page.goto("/volunteer");
  await (
    await openLocalAccountSwitcher(page)
  )
    .locator('[data-switch-user="local-fixture-user-robin"]')
    .click();
  await expect(
    page.getByRole("button", { name: "Create", exact: true }),
  ).toBeVisible();
  const post = async (data: object) => {
    const response = await page.request.post("/api/v1/events/action", {
      headers: { origin: baseURL! },
      data,
    });
    expect(response.status(), await response.text()).toBe(200);
    return response.json();
  };
  const create = async (spots: number) => {
    const meetingPoint = `Over limits ${crypto.randomUUID()}`;
    await post({
      action: "save",
      event: {
        includesOrientation: true,
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        meetingPoint,
        meetingPointUrl: "",
        spots,
        minMedicSpots: 0,
        minNewVolunteerSpots: 0,
        open: true,
        hidden: false,
      },
    });
    await page.goto("/events");
    const created = page
      .locator("[data-live-event]")
      .filter({ hasText: meetingPoint });
    return (await created.getAttribute("data-live-event"))!;
  };
  const full = await create(1);
  const roomy = await create(8);
  for (const [id, name] of [
    [full, "First Person"],
    [roomy, "Moving Person"],
  ])
    await post({
      action: "add-volunteers",
      id,
      volunteers: [{ name, medic: false, newVolunteer: false }],
    });
  await page.goto("/events");
  const card = page.locator(`[data-live-event="${full}"]`);
  const people = card.locator(".volunteer-roster .event-roster-list > li");
  await card.getByRole("button", { name: "Add volunteers" }).click();
  const form = card.locator("form[data-add-attendee]");
  await form.getByRole("combobox").fill("Second Person");
  await form.getByRole("option", { name: /^Manually add/ }).click();
  const add = form.getByRole("button", { name: "Add", exact: true });
  await add.click();
  const ask = page.getByRole("dialog", { name: "Add anyway?" });
  await expect(ask).toContainText("This patrol is full (1 of 1 spots taken).");
  await ask.getByRole("button", { name: "Cancel", exact: true }).click();
  // Nothing is added, and the typed name is still there to change.
  await expect(form.getByRole("textbox", { name: "Name" })).toHaveValue(
    "Second Person",
  );
  await expect(form.locator("[data-form-message]")).toBeHidden();
  await expect(people).toHaveCount(1);
  await add.click();
  await ask.getByRole("button", { name: "Add anyway", exact: true }).click();
  await expect(people).toHaveCount(2);
  await expect(form).not.toBeVisible();

  const source = page.locator(`[data-live-event="${roomy}"]`);
  await source.locator(".volunteer-roster > summary").click();
  await source.locator("[data-signup-menu-trigger]").click();
  await source
    .getByRole("menuitem", { name: "Move volunteer", exact: true })
    .click();
  const move = page.getByRole("dialog", {
    name: "Move volunteer",
    exact: true,
  });
  await move.getByLabel("Destination", { exact: true }).selectOption(full);
  await move
    .getByRole("button", { name: "Move volunteer", exact: true })
    .click();
  const askMove = page.getByRole("dialog", { name: "Move anyway?" });
  await expect(askMove).toContainText(
    "This patrol is full (2 of 1 spots taken).",
  );
  await askMove
    .getByRole("button", { name: "Move anyway", exact: true })
    .click();
  await expect(people).toHaveCount(3);
  await expect(
    source.locator(".volunteer-roster .event-roster-list > li"),
  ).toHaveCount(0);
});
