import { expect, test, type Page } from "@playwright/test";
import { addCalendarDays, vancouverInput } from "../../src/data/event-time";
import { fillDateInput } from "../helpers/date-input";
import {
  createLocalAccount,
  approveLocalApplication,
  openLocalAccountSwitcher,
  signInLocalAuthenticatorAccount,
} from "../helpers/local-account";

// Loading waiting changes ends the new status of sample volunteers whose first
// patrol is over. Do that first, so events don't change during a polling test.
async function finishSamplePatrols(page: Page) {
  const response = await page.request.get("/api/v1/pending-actions");
  expect(response.status(), await response.text()).toBe(200);
}

test("event checks run every five seconds, retry failures, and pause without overlapping requests", async ({
  page,
  baseURL,
}) => {
  await signInLocalAuthenticatorAccount(page.request, baseURL!);
  await finishSamplePatrols(page);
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  let checks = 0;
  let finishedChecks = 0;
  page.on("requestfinished", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/events/version")
      finishedChecks++;
  });
  let version: string | null = null;
  let release!: () => void;
  const heldCheck = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname === "/api/v1/events/version",
    async (route) => {
      const check = ++checks;
      version ??= await page
        .locator("[data-event-browser]")
        .getAttribute("data-event-version");
      if (check === 5) await heldCheck;
      await route.fulfill(
        check === 3
          ? { status: 503, body: "Temporary failure" }
          : { json: { version } },
      );
    },
  );
  let pageRefreshes = 0;
  page.on("request", (request) => {
    if (
      new URL(request.url()).pathname === "/events" &&
      request.resourceType() !== "document"
    )
      pageRefreshes++;
  });
  try {
    await page.goto("/events");
    await expect.poll(() => checks).toBe(1);
    await expect.poll(() => finishedChecks).toBe(1);
    await page.clock.runFor(4_999);
    expect(checks).toBe(1);
    await page.clock.runFor(1);
    await expect.poll(() => checks).toBe(2);
    await expect.poll(() => finishedChecks).toBe(2);
    await page.clock.runFor(5_000);
    await expect.poll(() => checks).toBe(3);
    await expect.poll(() => finishedChecks).toBe(3);
    await page.clock.runFor(5_000);
    await expect.poll(() => checks).toBe(4);
    await expect.poll(() => finishedChecks).toBe(4);
    expect(pageRefreshes).toBe(0);

    await page.clock.runFor(5_000);
    await expect.poll(() => checks).toBe(5);
    await page.clock.runFor(15_000);
    expect(checks).toBe(5);
    const completed = page.waitForEvent("requestfinished", {
      predicate: (request) =>
        new URL(request.url()).pathname === "/api/v1/events/version",
    });
    release();
    await completed;
    await page.clock.runFor(5_000);
    await expect.poll(() => checks).toBe(6);

    await page.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        value: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.clock.runFor(15_000);
    expect(checks).toBe(6);
    await page.evaluate(() => {
      Reflect.deleteProperty(document, "hidden");
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(() => checks).toBe(7);

    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    await page.clock.runFor(15_000);
    expect(checks).toBe(7);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("pageshow"));
      window.dispatchEvent(new Event("pageshow"));
    });
    await expect.poll(() => checks).toBe(8);
    await page.clock.runFor(5_000);
    await expect.poll(() => checks).toBe(9);
    expect(pageRefreshes).toBe(0);
  } finally {
    release();
  }
});

// Its fake clock must not advance before the page has handled each check, which
// can lag under parallel load.
test("event polling pauses after five idle minutes and checks for updates on return without reloading @serial", async ({
  page,
  baseURL,
}) => {
  await signInLocalAuthenticatorAccount(page.request, baseURL!);
  await finishSamplePatrols(page);
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  let checks = 0;
  let finishedChecks = 0;
  let version: string | null = null;
  page.on("requestfinished", (request) => {
    if (new URL(request.url()).pathname === "/api/v1/events/version")
      finishedChecks++;
  });
  await page.route(
    (url) => url.pathname === "/api/v1/events/version",
    async (route) => {
      const check = ++checks;
      version ??= await page
        .locator("[data-event-browser]")
        .getAttribute("data-event-version");
      await route.fulfill({
        json: { version: check === 5 ? "0".repeat(64) : version },
      });
    },
  );
  await page.goto("/events");
  await expect.poll(() => finishedChecks).toBe(1);
  let documents = 0;
  let pageRefreshes = 0;
  let finishedRefreshes = 0;
  page.on("request", (request) => {
    if (request.resourceType() === "document") documents++;
    else if (new URL(request.url()).pathname === "/events") pageRefreshes++;
  });
  page.on("requestfinished", (request) => {
    if (
      request.resourceType() !== "document" &&
      new URL(request.url()).pathname === "/events"
    )
      finishedRefreshes++;
  });

  await page.clock.fastForward(240_000);
  await expect.poll(() => finishedChecks).toBe(2);
  await page.mouse.move(20, 20);
  expect(checks).toBe(2);
  // Activity extends the deadline past the original five-minute timeout.
  await page.clock.fastForward(60_000);
  await expect.poll(() => finishedChecks).toBe(3);
  await page.clock.fastForward(239_999);
  await expect.poll(() => finishedChecks).toBe(4);
  await page.clock.runFor(1);
  await page.clock.fastForward(300_000);
  expect(checks).toBe(4);
  expect(pageRefreshes).toBe(0);

  // A changed version on return refreshes the content, not the document.
  await page.keyboard.press("Shift");
  await expect.poll(() => finishedChecks).toBe(5);
  await expect.poll(() => pageRefreshes).toBe(1);
  // Timer ticks are skipped while a refresh is still loading.
  await expect.poll(() => finishedRefreshes).toBe(1);
  await page.clock.runFor(4_999);
  expect(checks).toBe(5);
  await page.clock.runFor(1);
  await expect.poll(() => finishedChecks).toBe(6);

  await page.evaluate(() => {
    Object.defineProperty(document, "hidden", {
      configurable: true,
      value: true,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await page.clock.fastForward(300_000);
  await page.evaluate(() => {
    for (const type of [
      "pointerdown",
      "pointermove",
      "keydown",
      "input",
      "click",
      "wheel",
    ])
      document.dispatchEvent(new Event(type));
    window.dispatchEvent(new Event("focus"));
  });
  await page.clock.runFor(5_000);
  expect(checks).toBe(6);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden");
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => finishedChecks).toBe(7);
  await page.clock.runFor(5_000);
  await expect.poll(() => finishedChecks).toBe(8);
  expect(documents).toBe(0);
  expect(pageRefreshes).toBe(1);
});

test("an open event editor stays a modal dialog when polling reorders events", async ({
  page,
  baseURL,
}) => {
  test.skip(
    !baseURL?.startsWith("http://localhost:"),
    "Local D1 development only",
  );
  await page.goto("/volunteer");
  await (
    await openLocalAccountSwitcher(page)
  )
    .locator('[data-switch-user="local-fixture-user-robin"]')
    .click();
  await expect(
    page.getByRole("button", { name: "Create", exact: true }),
  ).toBeVisible();
  const now = Date.now();
  const save = async (hours: number, meetingPoint: string, saved = {}) => {
    const response = await page.request.post("/api/v1/events/action", {
      headers: { origin: baseURL! },
      data: {
        action: "save",
        ...saved,
        event: {
          startsAt: new Date(now + hours * 3_600_000).toISOString(),
          meetingPoint,
          meetingPointUrl: "",
          spots: 4,
          open: true,
          hidden: false,
        },
      },
    });
    expect(response.status(), await response.text()).toBe(200);
  };
  const moved = `Moved patrol ${crypto.randomUUID()}`;
  const edited = `Edited patrol ${crypto.randomUUID()}`;
  await save(30, moved);
  await save(31, edited);
  await page.goto("/events");
  const cards = page.locator("[data-event-list] > [data-live-event]");
  const movedCard = cards.filter({ hasText: moved });
  const editedCard = cards.filter({ hasText: edited });
  const order = async () => {
    const texts = await cards.allTextContents();
    return [moved, edited].sort(
      (a, b) =>
        texts.findIndex((text) => text.includes(a)) -
        texts.findIndex((text) => text.includes(b)),
    );
  };
  await expect(movedCard).toHaveCount(1);
  expect(await order()).toEqual([moved, edited]);
  const move = async (hours: number) =>
    save(hours, moved, {
      id: await movedCard.getAttribute("data-live-event"),
      version: Number(
        await movedCard
          .locator('[data-event-save] [name="version"]')
          .inputValue(),
      ),
    });
  await editedCard.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = editedCard.getByRole("dialog", {
    name: "Edit event",
    exact: true,
  });
  const draft = editor.getByLabel("Meeting point", { exact: true });
  await draft.fill("Unsaved draft");
  await move(32);
  await expect.poll(order, { timeout: 15_000 }).toEqual([edited, moved]);
  expect(await editor.evaluate((dialog) => dialog.matches(":modal"))).toBe(
    true,
  );
  await expect(draft).toBeFocused();
  await expect(draft).toHaveValue("Unsaved draft");

  // Nor may an update enable Save while a cancellation is being sent.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/api/v1/events/action", async (route) => {
    await gate;
    await route.fulfill({ status: 503, json: { message: "Try again." } });
  });
  await editor.getByRole("button", { name: "Cancel event" }).click();
  await editor.getByRole("button", { name: "Confirm cancellation" }).click();
  const saveButton = editor.getByRole("button", { name: "Save", exact: true });
  await expect(saveButton).toBeDisabled();
  await move(30);
  await expect.poll(order, { timeout: 15_000 }).toEqual([moved, edited]);
  await expect(saveButton).toBeDisabled();
  release();
  await expect(saveButton).toBeEnabled();
  await editor.getByRole("button", { name: "Keep event" }).click();
  await page.keyboard.press("Escape");
  await expect(editor).toBeHidden();
});

test("other viewers see signups and cancellations through polling without losing focus or drafts", async ({
  page,
  browser,
  baseURL,
}) => {
  // Four viewers wait for several polls, which takes over 20 seconds alone.
  test.setTimeout(60_000);
  test.skip(
    !baseURL?.startsWith("http://localhost:"),
    "Local D1 development only",
  );
  await page.goto("/volunteer");
  await (
    await openLocalAccountSwitcher(page)
  )
    .locator('[data-switch-user="local-fixture-user-robin"]')
    .click();
  await expect(
    page.getByRole("button", { name: "Create", exact: true }),
  ).toBeVisible();
  const meetingPoint = `Live availability ${crypto.randomUUID()}`;
  const created = await page.request.post("/api/v1/events/action", {
    headers: { origin: baseURL! },
    data: {
      action: "save",
      event: {
        startsAt: new Date(Date.now() + 86_400_000).toISOString(),
        meetingPoint,
        meetingPointUrl: "",
        spots: 4,
        minMedicSpots: 2,
        minNewVolunteerSpots: 0,
        maxNewVolunteers: 4,
        open: true,
        hidden: false,
      },
    },
  });
  expect(created.status(), await created.text()).toBe(200);
  const organizerCard = page
    .locator("[data-live-event]")
    .filter({ hasText: meetingPoint });
  // Creating the event in a different request must also update this viewer.
  await expect(organizerCard).toBeVisible({ timeout: 15_000 });
  const eventId = await organizerCard.getAttribute("data-live-event");
  const visitorContext = await browser.newContext();
  const viewerContext = await browser.newContext();
  const attendeeContext = await browser.newContext();
  try {
    const visitor = await visitorContext.newPage();
    const viewer = await viewerContext.newPage();
    const attendee = await attendeeContext.newPage();
    const viewerAccount = await createLocalAccount(viewer.request, baseURL!);
    const attendeeAccount = await createLocalAccount(
      attendee.request,
      baseURL!,
    );
    for (const [current, account] of [
      [viewer, viewerAccount],
      [attendee, attendeeAccount],
    ] as const) {
      const completed = await current.request.post("/api/v1/account/naloxone", {
        headers: { origin: baseURL! },
        data: { userId: account.id, completed: true },
      });
      expect(completed.status(), await completed.text()).toBe(200);
      await approveLocalApplication(page.request, baseURL!, account.id);
    }
    const errors: string[] = [];
    for (const current of [page, visitor, viewer, attendee])
      current.on("pageerror", (error) => errors.push(error.message));
    await Promise.all([
      visitor.goto(`${baseURL}/volunteer?type=orientation`),
      viewer.goto(`${baseURL}/events?type=orientation`),
      attendee.goto(`${baseURL}/events?type=orientation`),
    ]);
    const card = (current: typeof page) =>
      current.locator(`[data-live-event="${eventId}"]`);
    await expect(
      visitor.locator("[data-live-event], [data-event-list]"),
    ).toHaveCount(0);
    // A numeric false signup flag must not render an extra zero before the count.
    for (const current of [page, viewer, attendee]) {
      const availability = card(current).locator("[data-event-availability]");
      await expect(availability).toHaveText("Open · 4 of 4 spots remaining");
      await expect(availability).toHaveAttribute("aria-live", "polite");
      await expect(availability).toHaveAttribute("aria-atomic", "true");
    }
    const reserved = await page.request.post("/api/v1/events/action", {
      headers: { origin: baseURL! },
      data: { action: "join", id: eventId },
    });
    expect(reserved.status(), await reserved.text()).toBe(200);
    for (const current of [viewer, attendee]) {
      await expect(
        card(current).locator("[data-event-availability]"),
      ).toHaveText("Open · 3 of 4 spots remaining", { timeout: 15_000 });
      await expect(
        card(current).getByRole("button", { name: "Register", exact: true }),
      ).toHaveClass("btn btn-green");
      await expect(card(current)).not.toContainText(/You can(?:’t)? register/);
    }
    await organizerCard
      .getByRole("button", { name: "Edit", exact: true })
      .click();
    const editor = page.getByRole("dialog", {
      name: "Edit event",
      exact: true,
    });
    await editor
      .getByLabel("Meeting point", { exact: true })
      .fill("Unsaved organizer draft");
    await card(viewer)
      .getByRole("button", { name: "Register", exact: true })
      .focus();
    const documents: string[] = [];
    viewer.on("request", (request) => {
      if (request.resourceType() === "document") documents.push(request.url());
    });
    let failedRefreshes = 0;
    await viewer.route("**/events?type=orientation", (route) => {
      if (failedRefreshes++ === 0)
        return route.fulfill({ status: 503, body: "Temporary failure" });
      return route.continue();
    });
    await card(attendee)
      .getByRole("button", { name: "Register", exact: true })
      .click();
    await expect(
      card(attendee).getByText("Registered", { exact: true }),
    ).toBeVisible();
    await expect(
      card(attendee).locator("[data-event-availability]"),
    ).toHaveText("Registered · 2 of 4 spots remaining");
    await expect(
      card(attendee).getByRole("button", { name: "Unregister", exact: true }),
    ).toBeEnabled();
    await expect(card(viewer).locator("[data-event-availability]")).toHaveText(
      "Open · 2 of 4 spots remaining",
      { timeout: 15_000 },
    );
    await expect(
      card(viewer).getByText(
        "The remaining places are reserved for approved medics or new volunteers.",
        { exact: true },
      ),
    ).toHaveCount(1);
    await expect(card(viewer).locator(".volunteer-spots-full")).toHaveCount(0);
    await expect(card(viewer)).not.toContainText(/You can(?:’t)? register/);
    await expect(organizerCard.locator("[data-event-availability]")).toHaveText(
      "Registered · 2 of 4 spots remaining",
      { timeout: 15_000 },
    );
    await expect(
      organizerCard.locator(".volunteer-spots, [data-live-signup]"),
    ).toHaveCount(2);
    await expect(
      card(viewer).getByRole("button", { name: "Register", exact: true }),
    ).toHaveCount(0);
    // The focused registration action disappeared; keep focus on its event.
    await expect(card(viewer)).toBeFocused();
    expect(failedRefreshes).toBeGreaterThanOrEqual(2);
    await viewer.unroute("**/events?type=orientation");
    await expect(
      editor.getByLabel("Meeting point", { exact: true }),
    ).toHaveValue("Unsaved organizer draft");
    await expect(editor).toBeVisible();
    await expect(viewer).toHaveURL(/\?type=orientation$/);
    await editor.getByRole("button", { name: "Close", exact: true }).click();
    await expect(
      organizerCard.locator(".volunteer-roster > summary"),
    ).toHaveText("Volunteers (2)");
    // Pause polling while the attendee cancels. Becoming visible must catch up
    // even though the cancellation happened while this viewer was hidden.
    await viewer.evaluate(() => {
      Object.defineProperty(document, "hidden", {
        configurable: true,
        value: true,
      });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await card(attendee)
      .getByRole("button", { name: "Unregister", exact: true })
      .click();
    await attendee
      .getByRole("dialog", { name: "Unregister from this event?", exact: true })
      .getByRole("button", { name: "Unregister", exact: true })
      .click();
    await expect(
      card(attendee).getByText("Registered", { exact: true }),
    ).toHaveCount(0);
    await expect(
      card(attendee).locator("[data-event-availability]"),
    ).toHaveText("Open · 3 of 4 spots remaining");
    await expect(
      card(attendee).getByRole("button", { name: "Register", exact: true }),
    ).toBeEnabled();
    await expect(card(visitor)).toHaveCount(0);
    await viewer.evaluate(() => {
      Reflect.deleteProperty(document, "hidden");
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(card(viewer).locator("[data-event-availability]")).toHaveText(
      "Open · 3 of 4 spots remaining",
      { timeout: 15_000 },
    );
    await expect(card(viewer)).not.toContainText(/You can(?:’t)? register/);
    await expect(
      card(viewer).getByRole("button", { name: "Register", exact: true }),
    ).toBeEnabled();
    await expect(
      card(viewer).getByRole("button", { name: "Register", exact: true }),
    ).toHaveClass("btn btn-green");
    await expect(
      organizerCard.locator(".volunteer-roster > summary"),
    ).toHaveText("Volunteers (1)");
    expect(documents).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await Promise.all([
      visitorContext.close(),
      viewerContext.close(),
      attendeeContext.close(),
    ]);
  }
});

test("past patrol months keep their disclosure state through a live refresh", async ({
  page,
  baseURL,
}) => {
  await signInLocalAuthenticatorAccount(page.request, baseURL!);
  await page.goto("/events");
  const browser = page.locator("[data-event-browser]");
  const months = browser.locator("[data-history-month]");
  const newest = months.first();
  const summary = newest.locator(":scope > summary");
  const cards = newest.locator("[data-past-event-list] > [data-live-event]");
  await expect(cards.first()).toBeVisible();
  const count = await cards.count();
  await expect(summary.locator("[data-month-count]")).toHaveText(
    `${count} ${count === 1 ? "patrol" : "patrols"}`,
  );
  await expect(browser.locator("[data-history-month][open]")).toHaveCount(1);
  await summary.click();
  await expect(cards.first()).toBeHidden();

  // Force the next check to fetch fresh markup without modifying any patrols.
  await browser.evaluate((root) =>
    root.setAttribute("data-event-version", "stale"),
  );
  await expect(browser).toHaveAttribute(
    "data-event-version",
    /^[a-f0-9]{64}$/,
    {
      timeout: 15_000,
    },
  );
  await expect(newest).toBeVisible();
  await expect(cards).toHaveCount(count);
  await expect(cards.first()).toBeHidden();
  await summary.click();
  await expect(cards.first()).toBeVisible();
});

// It counts every listed event card, so it needs fresh data.
test("Unregister is greyed out for the rest of a patrol once its deadline passes", async ({
  page,
  playwright,
  baseURL,
}) => {
  const organizer = await playwright.request.newContext({ baseURL });
  await signInLocalAuthenticatorAccount(organizer, baseURL!);
  const volunteer = await createLocalAccount(page.request, baseURL!);
  const completed = await page.request.post("/api/v1/account/naloxone", {
    headers: { origin: baseURL! },
    data: { userId: volunteer.id, completed: true },
  });
  expect(completed.status(), await completed.text()).toBe(200);
  await approveLocalApplication(organizer, baseURL!, volunteer.id);
  const meetingPoint = `Closed deadline ${crypto.randomUUID()}`;
  const created = await organizer.post("/api/v1/events/action", {
    headers: { origin: baseURL! },
    data: {
      action: "save",
      event: {
        startsAt: new Date(Date.now() - 40 * 60_000).toISOString(),
        endTime: vancouverInput(Date.now() + 60 * 60_000).slice(11),
        meetingPoint,
        meetingPointUrl: "",
        spots: 8,
        open: true,
        hidden: false,
      },
    },
  });
  expect(created.status(), await created.text()).toBe(200);
  await page.goto("/volunteer");
  const card = page
    .locator("[data-event-list] > [data-ongoing]")
    .filter({ hasText: meetingPoint });
  await expect(card).toBeVisible();
  // Nothing to unregister from yet, and registering has closed.
  await expect(card.locator(".volunteer-actions .btn")).toHaveCount(0);
  const added = await organizer.post("/api/v1/events/action", {
    headers: { origin: baseURL! },
    data: {
      action: "add-volunteers",
      id: await card.getAttribute("data-live-event"),
      volunteers: [{ userId: volunteer.id }],
    },
  });
  expect(added.status(), await added.text()).toBe(200);
  await page.reload();
  const unregister = card.getByRole("button", {
    name: "Unregister",
    exact: true,
  });
  await expect(unregister).toBeVisible();
  await expect(unregister).toBeDisabled();
  await expect(card.locator("[data-live-signup]")).toHaveCount(0);
  await expect(unregister).toHaveAttribute(
    "title",
    /^Unregistering closed at /,
  );
  await organizer.dispose();
});

test("events retain recurring dates, polling, actions and past events without filters @serial", async ({
  page,
  playwright,
  baseURL,
}) => {
  // End times are whole minutes, so the patrol runs for 20 to 80 seconds.
  test.setTimeout(180_000);
  test.skip(
    !baseURL?.startsWith("http://localhost:"),
    "Local D1 development only",
  );
  await page.goto("/volunteer");
  await (
    await openLocalAccountSwitcher(page)
  )
    .locator('[data-switch-user="local-fixture-user-robin"]')
    .click();
  await page.waitForURL(/\/events$/);
  await expect(page.getByRole("group", { name: "Filter events" })).toHaveCount(
    0,
  );
  const create = page.getByRole("button", { name: "Create", exact: true });
  await expect(create).toBeVisible();
  await expect(page.locator("[data-event-list]")).toBeVisible();
  const cards = page.locator("[data-live-event]");
  const before = await cards.count();
  await create.focus();
  const firstDate = addCalendarDays(vancouverInput(Date.now()).slice(0, 10), 1);
  const created = await page.request.post("/api/v1/events/action", {
    headers: { origin: baseURL! },
    data: {
      action: "save-series",
      series: {
        firstDate,
        localTime: "20:30",
        intervalWeeks: 1,
        endDate: null,
        meetingPoint: `Recurring polling ${crypto.randomUUID()}`,
        meetingPointUrl: "",
        spots: 8,
        open: true,
        hidden: false,
      },
    },
  });
  expect(created.status(), await created.text()).toBe(200);
  const { id } = await created.json();
  const occurrences = page.locator(
    `[data-event-list] > [data-event-series="${id}"]`,
  );
  await expect
    .poll(() => occurrences.count(), { timeout: 15_000 })
    .toBeGreaterThan(1);
  const added = await occurrences.count();
  await expect(cards).toHaveCount(before + added, { timeout: 15_000 });
  await expect(create).toBeFocused();

  await page.getByRole("button", { name: "Create", exact: true }).click();
  const editor = page.locator("#event-editor-new");
  await fillDateInput(editor, "startsAt", `${firstDate}T21:30`);
  const meetingPoint = `One-off count ${crypto.randomUUID()}`;
  await editor.getByLabel("Meeting point", { exact: true }).fill(meetingPoint);
  await editor.getByRole("button", { name: "Create", exact: true }).click();
  await expect(editor).not.toBeVisible();
  await expect(cards).toHaveCount(before + added + 1);
  await expect(
    page.locator("[data-live-event]").filter({ hasText: meetingPoint }),
  ).toBeVisible();

  // An occurrence with an expanded roster stays current while it runs, then moves
  // into management history at its end without losing attendance actions.
  const occurrence = occurrences.first();
  const occurrenceId = (await occurrence.getAttribute("data-live-event"))!;
  // Add a new volunteer, whose first patrol this is.
  const volunteerRequest = await playwright.request.newContext({ baseURL });
  const volunteer = await createLocalAccount(volunteerRequest, baseURL!);
  const completed = await volunteerRequest.post("/api/v1/account/naloxone", {
    headers: { origin: baseURL! },
    data: { userId: volunteer.id, completed: true },
  });
  expect(completed.status(), await completed.text()).toBe(200);
  await volunteerRequest.dispose();
  await approveLocalApplication(page.request, baseURL!, volunteer.id);
  const joined = await page.request.post("/api/v1/events/action", {
    headers: { origin: baseURL! },
    data: {
      action: "add-volunteers",
      id: occurrenceId,
      volunteers: [{ userId: volunteer.id }],
    },
  });
  expect(joined.status(), await joined.text()).toBe(200);
  await occurrence.locator(".volunteer-roster > summary").click();
  const startsAt = Date.now() + 12_000;
  const starting = await page.request.post("/api/v1/events/action", {
    headers: { origin: baseURL! },
    data: {
      action: "save",
      id: occurrenceId,
      version: Number(
        await occurrence
          .locator('[data-event-save] [name="version"]')
          .inputValue(),
      ),
      event: {
        startsAt: new Date(startsAt).toISOString(),
        endTime: vancouverInput(startsAt + 80_000).slice(11),
        meetingPoint: "Starting occurrence",
        meetingPointUrl: "",
        spots: 8,
        open: true,
        hidden: false,
      },
    },
  });
  expect(starting.status(), await starting.text()).toBe(200);
  const past = page.locator("[data-past-event-list]");
  const pastOccurrence = past.locator(`[data-live-event="${occurrenceId}"]`);
  const ongoing = page.locator(
    `[data-event-list] > [data-live-event="${occurrenceId}"][data-ongoing]`,
  );
  await expect(ongoing).toBeVisible({ timeout: 25_000 });
  await expect(pastOccurrence).toHaveCount(0);
  await expect(pastOccurrence).toBeVisible({ timeout: 110_000 });
  await expect(
    page.locator(`[data-event-list] > [data-live-event="${occurrenceId}"]`),
  ).toHaveCount(0);
  await expect(page.locator(`[data-live-event="${occurrenceId}"]`)).toHaveCount(
    1,
  );
  await expect(pastOccurrence.locator(".volunteer-roster")).toHaveAttribute(
    "open",
    "",
  );
  // Past events stay editable, but can't be cancelled.
  await expect(
    pastOccurrence.locator('[data-show-dialog^="event-editor-"]'),
  ).toHaveCount(1);
  await expect(pastOccurrence.locator("[data-event-cancel]")).toHaveCount(0);
  // The ended date moves to history; every later date was already listed.
  await expect(cards).toHaveCount(before + added + 1);
  // Their first patrol has ended, so they stop being new everywhere but here.
  await expect(async () => {
    const profile = await (
      await page.request.get(`/volunteers/${volunteer.id}`)
    ).text();
    expect(profile).toContain("Organizer controls");
    expect(profile).not.toContain("OG volunteer");
  }).toPass({ timeout: 25_000 });
  await expect(
    pastOccurrence.locator(".event-roster-row .attendee-new-volunteer"),
  ).toHaveCount(1);
  await expect(pastOccurrence.locator(".volunteer-roster")).toHaveAttribute(
    "open",
    "",
  );
  await page.goto(
    `/events?type=recurring&occurrence=${encodeURIComponent(occurrenceId)}`,
  );
  await expect(pastOccurrence).toBeVisible();
  await expect(
    page.locator(`[data-event-list] > [data-live-event="${occurrenceId}"]`),
  ).toHaveCount(0);
  await expect(occurrences.first()).toBeVisible();

  await page.goto("/events?type=orientation");
  expect(
    await page.locator("[data-past-event-list] > li").count(),
  ).toBeGreaterThan(0);
  await expect(page.getByRole("group", { name: "Filter events" })).toHaveCount(
    0,
  );
  await expect(page.locator("[data-live-event][hidden]")).toHaveCount(0);
});
