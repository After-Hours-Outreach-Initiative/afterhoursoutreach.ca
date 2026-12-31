import { expect, test } from "@playwright/test";

// It compares event versions, which change whenever another test edits events.
test("organizers view every page as a volunteer until they stop @serial", async ({
  page,
  baseURL,
}) => {
  test.skip(!baseURL?.startsWith("http://localhost:"), "Local D1 only");
  const switchTo = async (userId: string) => {
    const switched = await page.request.post("/api/v1/auth/dev/switch-user", {
      headers: { origin: baseURL! },
      data: { userId },
    });
    expect(switched.ok(), await switched.text()).toBe(true);
  };
  const banner = page.locator("[data-view-as-banner]");
  const nav = page.getByRole("navigation", { name: "Primary navigation" });
  const organizerLinks = nav.getByRole("link", {
    name: /^(Applications|Volunteers)/,
  });
  await switchTo("local-fixture-user-robin");
  await page.goto("/documents");
  await expect(page.getByRole("heading", { name: "Finance" })).toBeVisible();
  await expect(organizerLinks).toHaveCount(2);
  await expect(banner).toHaveCount(0);

  await page.locator("[data-account-menu] > summary").click();
  await page
    .locator("[data-account-menu]")
    .getByRole("link", { name: "View as" })
    .click();
  await expect(page).toHaveURL(/\/view-as$/);
  await page
    .getByRole("button", { name: "New volunteer", exact: true })
    .click();

  await expect(page).toHaveURL(/\/events$/);
  await expect(banner).toContainText("Viewing as New volunteer");
  await expect(organizerLinks).toHaveCount(0);
  // New volunteers see every patrol, and nothing can be submitted.
  const cards = page.locator("[data-event-list] [data-live-event]");
  for (const id of ["orientation", "patrol"])
    await expect(
      cards.and(page.locator(`[data-live-event="local-fixture-event-${id}"]`)),
    ).toHaveCount(1);
  await expect(page.locator("[data-live-signup]")).toHaveCount(0);
  await expect(
    page.locator("[data-show-dialog^='event-editor'], [data-bulk-select-mode]"),
  ).toHaveCount(0);
  for (const button of await page.locator(".volunteer-actions button").all())
    await expect(button).toBeDisabled();
  // Polling compares against the viewer's version.
  const matches = await page.evaluate(async () => {
    const browser = document.querySelector<HTMLElement>(
      "[data-event-browser]",
    )!;
    const url = new URL("/api/v1/events/version", location.origin);
    url.searchParams.set("viewAs", browser.dataset.eventViewAs!);
    const { version }: { version?: string } = await (await fetch(url)).json();
    return version === browser.dataset.eventVersion;
  });
  expect(matches).toBe(true);

  // The choice follows them to other pages, public ones included.
  await nav.getByRole("link", { name: "Documents" }).click();
  await expect(page).toHaveURL(/\/documents$/);
  await expect(banner).toBeVisible();
  await expect(page.getByRole("heading", { name: "Finance" })).toHaveCount(0);
  await page.goto("/about");
  await expect(banner).toBeVisible();
  await expect(organizerLinks).toHaveCount(0);
  await page.goto("/volunteer/account");
  await expect(page.locator("#account-notifications-heading")).toHaveCount(0);

  // Organizer pages explain themselves, and stopping opens them.
  for (const path of [
    "/applications",
    "/audit-log",
    "/volunteers/local-fixture-user-robin",
    "/applications/local-fixture-user-robin",
    "/volunteers",
  ]) {
    await page.goto(path);
    await expect(page).toHaveURL(
      `${baseURL}/view-as?from=${encodeURIComponent(path)}`,
    );
  }
  await expect(
    page.getByText("That page isn't available when viewing as New volunteer."),
  ).toBeVisible();
  await banner.getByRole("button", { name: "Stop viewing" }).click();
  await expect(page).toHaveURL(/\/volunteers$/);
  await expect(banner).toHaveCount(0);
  await expect(organizerLinks).toHaveCount(2);

  // Volunteers are an autocomplete: matches appear only after typing.
  await page.goto("/view-as");
  const search = page.getByRole("combobox", { name: "Search volunteers" });
  await search.fill("zzz");
  await expect(page.locator("[data-view-as-empty]")).toBeVisible();
  await search.press("Enter");
  await expect(page).toHaveURL(/\/view-as$/);
  const first = page
    .locator("[data-view-as-suggestions] [role=option]")
    .first();
  await search.fill((await first.getAttribute("data-search"))!);
  await expect(first).toBeVisible();
  const name = (await first
    .locator(".compact-person-name > span")
    .first()
    .textContent())!.trim();
  await search.press("Enter");
  await expect(page).toHaveURL(/\/events$/);
  await expect(banner).toContainText(`Viewing as ${name}`);
  await expect(page.locator("[data-live-signup]")).toHaveCount(0);

  const choose = (view: string) =>
    page.request.post("/api/v1/account/view-as", {
      headers: { origin: baseURL! },
      data: { view },
    });
  expect((await choose("person:missing")).status()).toBe(404);
  // Organizers see what this organizer already sees.
  expect((await choose("person:local-fixture-user-robin")).status()).toBe(404);

  // Another session never inherits the view.
  await switchTo("local-fixture-user-robin");
  await page.goto("/events");
  await expect(banner).toHaveCount(0);
});
