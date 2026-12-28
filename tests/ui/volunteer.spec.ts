import { makeWaitingRequest } from "../helpers/pending-action";
import { calendarMonthStart } from "../../src/data/event-calendar";
import { expect, test } from "@playwright/test";
import {
  addCalendarDays,
  formatEventDate,
  vancouverInput,
  vancouverInstant,
} from "../../src/data/event-time";
import { social } from "../../src/data/site";
import {
  createLocalAccount,
  expectSelectedLocalAccount,
  openLocalAccountSwitcher,
  sampleAnswers,
  signInLocalAuthenticatorAccount,
} from "../helpers/local-account";

test.use({
  extraHTTPHeaders: async ({}, use) => {
    // Isolate both browser and API requests from other tests' IP budgets.
    const ip = crypto.getRandomValues(new Uint8Array(2));
    await use({ "cf-connecting-ip": `198.18.${ip[0]}.${ip[1]}` });
  },
});

test.beforeEach(async ({ page, baseURL }) => {
  test.skip(
    !baseURL?.startsWith("http://localhost:"),
    "Local D1 development only",
  );
  await page.goto("/volunteer");
});

for (const width of [1280, 375, 320]) {
  test(`signed-out volunteer page hides events and keeps sign-in below navigation at ${width}px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 812 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    const expectCardBelowNavigation = async () => {
      await expect
        .poll(async () => {
          const [card, header] = await Promise.all([
            page.locator("#volunteer-signin").boundingBox(),
            page.locator("header").boundingBox(),
          ]);
          if (!card || !header) return -1;
          return card.y - (header.y + header.height);
        })
        .toBeGreaterThanOrEqual(16);
    };
    await expect(
      page.locator("[data-live-event], [data-event-list]"),
    ).toHaveCount(0);
    await expectCardBelowNavigation();

    await page.reload();
    await expectCardBelowNavigation();
  });
}

test("volunteer-page sign-in is usable on mobile and opens the shared code form", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const emails: string[] = [];
  await page.route(
    "**/api/v1/auth/email-otp/send-verification-otp**",
    (route) => {
      emails.push(route.request().postDataJSON().email);
      return route.fulfill({ json: { success: true } });
    },
  );
  await page
    .getByRole("textbox", { name: "Email", exact: true })
    .fill("mobile@example.org");
  await page.getByRole("button", { name: "Continue with Email" }).click();
  await expect(page.getByLabel("Six-digit code")).toBeVisible();
  await expect(page.getByLabel("Six-digit code")).toBeFocused();
  expect(emails).toEqual(["mobile@example.org"]);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth > innerWidth,
    ),
  ).toBe(false);
});

test("events show all permitted event types and ignore legacy filters while preserving deep links", async ({
  page,
}) => {
  await (
    await openLocalAccountSwitcher(page)
  )
    .locator('[data-switch-user="local-fixture-user-dana"]')
    .click();
  await expect(page.locator("[data-event-list]")).toBeVisible();
  for (const type of ["all", "orientation", "one-off", "recurring"]) {
    await page.goto(
      `/events?type=${type}&occurrence=local-fixture-event-orientation`,
    );
    await expect(
      page.getByRole("group", { name: "Filter events" }),
    ).toHaveCount(0);
    const cards = page.locator("[data-live-event]");
    const types = await cards.evaluateAll((nodes) =>
      nodes.map((node) => (node as HTMLElement).dataset.includesOrientation),
    );
    expect(types).toContain("true");
    expect(types).toContain("false");
    await expect(page.locator("[data-live-event][hidden]")).toHaveCount(0);
    await expect(
      page.locator('[data-live-event="local-fixture-event-orientation"]'),
    ).toBeVisible();
    expect(new URL(page.url()).searchParams.get("occurrence")).toBe(
      "local-fixture-event-orientation",
    );
  }
  const response = await page.request.get("/api/v1/events");
  expect(response.ok()).toBe(true);
  const { events } = await response.json();
  for (const event of events) {
    const card = page.locator(`[data-live-event="${event.id}"]`);
    await expect(card.getByRole("heading", { level: 3 })).toHaveText(
      formatEventDate(event.startsAt),
    );
    await expect(card.locator(".volunteer-event-heading + p")).toHaveText(
      event.includesOrientation ? "Orientation + Patrol" : "Patrol",
    );
  }
});

// A smooth scroll here can leave the fixed app dock behind on iOS.
for (const { device, ios } of [
  { device: "an iPhone", ios: true },
  { device: "other phones", ios: false },
])
  test(`calendar dates ${ios ? "jump" : "glide"} to their event on ${device} and keep the dock in place`, async ({
    page,
  }) => {
    await page.addInitScript((ios) => {
      const supports = CSS.supports.bind(CSS) as (...args: string[]) => boolean;
      CSS.supports = (...args: string[]) =>
        args[0] === "-webkit-touch-callout" ? ios : supports(...args);
      const scrollIntoView = Element.prototype.scrollIntoView;
      Element.prototype.scrollIntoView = function (options) {
        if (this.matches("[data-live-event]") && typeof options === "object")
          document.documentElement.dataset.eventScroll = options.behavior;
        scrollIntoView.call(this, options);
      };
    }, ios);
    await page.setViewportSize({ width: 390, height: 844 });
    await (
      await openLocalAccountSwitcher(page)
    )
      .locator('[data-switch-user="local-fixture-user-dana"]')
      .click();
    // Scripts reveal the month buttons, and handle date taps from then on.
    await expect(page.locator('[data-calendar-step="next"]')).toBeVisible();
    const link = page.locator("[data-calendar-event]").last();
    const id = await link.getAttribute("data-calendar-event");
    const card = page.locator(`[data-live-event="${id}"]`);
    await link.click();
    await expect(page).toHaveURL(new RegExp(`#event-${id}$`));
    await expect(card).toBeFocused();
    await expect(card).toBeInViewport();
    await expect(page.locator("html")).toHaveAttribute(
      "data-event-scroll",
      ios ? "instant" : "smooth",
    );
    expect(
      await page
        .locator(".app-dock")
        .evaluate((dock) => innerHeight - dock.getBoundingClientRect().bottom),
    ).toBeCloseTo(0, 0);
    await page.goBack();
    await expect(page).not.toHaveURL(/#event-/);
    await expect(link).toBeInViewport();
  });

// It counts and pages through every listed event, so it needs fresh data.
test("event calendar links visible cards, reaches later months, and survives live event changes @serial", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(45_000);
  await (
    await openLocalAccountSwitcher(page)
  )
    .locator('[data-switch-user="local-fixture-user-robin"]')
    .click();
  await expect(
    page.getByRole("button", { name: "Create", exact: true }),
  ).toBeVisible();
  await expect(page.locator("[data-event-calendar]")).toBeVisible();
  const today = vancouverInput(Date.now()).slice(0, 10);
  const date = await page
    .locator(
      "[data-event-calendar] td:not([data-calendar-overflow]):not(:has(a)):has(.event-calendar-day)",
    )
    .evaluateAll(
      (cells, earliest) =>
        cells
          .map((cell) => cell.getAttribute("data-calendar-date")!)
          .find((date) => date >= earliest)!,
      addCalendarDays(today, 2),
    );
  expect(date).toBeTruthy();
  const makeEvent = async (
    day: string,
    time: string,
    includesOrientation: boolean,
  ) => {
    const event = {
      includesOrientation,
      startsAt: vancouverInstant(`${day}T${time}`),
      meetingPoint: `Calendar ${crypto.randomUUID()}`,
      meetingPointUrl: "",
      spots: 10,
      open: true,
      hidden: false,
    };
    const response = await page.request.post("/api/v1/events/action", {
      headers: { origin: baseURL! },
      data: { action: "save", event },
    });
    expect(response.status(), await response.text()).toBe(200);
    const listed = await page.request.get("/api/v1/events");
    const { events } = await listed.json();
    const created = events.find(
      (item: { meetingPoint: string }) =>
        item.meetingPoint === event.meetingPoint,
    );
    expect(created).toBeDefined();
    return { id: created.id as string, event };
  };
  const patrol = await makeEvent(date, "18:00", false);
  const orientation = await makeEvent(date, "19:00", true);
  // The calendar links only the first event of a day, so these need two
  // consecutive days next month with no events of their own.
  const { events: listed } = await (
    await page.request.get("/api/v1/events")
  ).json();
  const taken = new Set(
    listed.map((item: { startsAt: string | number }) =>
      vancouverInput(new Date(item.startsAt).getTime()).slice(0, 10),
    ),
  );
  const nextMonth = calendarMonthStart(today, 1);
  const distantDate = Array.from({ length: 20 }, (_, offset) =>
    addCalendarDays(nextMonth, offset + 5),
  ).find((day) => !taken.has(day) && !taken.has(addCalendarDays(day, 1)));
  expect(distantDate).toBeTruthy();
  const laterDate = addCalendarDays(distantDate!, 1);
  const distant = await makeEvent(distantDate!, "20:00", true);
  const laterDistant = await makeEvent(laterDate, "21:00", true);
  const rendered = await page.goto(`/volunteer?occurrence=${orientation.id}`);
  const renderedLinks = await page.evaluate(
    ({ html, date }) =>
      [
        ...new DOMParser()
          .parseFromString(html, "text/html")
          .querySelectorAll(
            `[data-event-calendar] [data-calendar-date="${date}"] a`,
          ),
      ].map((link) => link.getAttribute("data-calendar-event")),
    { html: await rendered!.text(), date },
  );
  expect(renderedLinks).toEqual([patrol.id]);
  const documents: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "document") documents.push(request.url());
  });
  const calendar = page.locator("[data-event-calendar]");
  const link = (id: string) =>
    calendar.locator(`[data-calendar-event="${id}"]`);
  const card = (id: string) => page.locator(`[data-live-event="${id}"]`);
  const monthStart = (await calendar.getAttribute("data-calendar-start"))!;
  const first = new Date(`${monthStart}T00:00:00Z`);
  const monthEnd = new Date(first);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  const rows = Math.ceil((first.getUTCDay() + monthEnd.getUTCDate()) / 7);
  await expect(calendar.locator("tbody tr")).toHaveCount(rows);
  await expect(calendar.locator("td")).toHaveCount(rows * 7);
  await expect(calendar.locator("[data-calendar-range]")).toHaveText(
    new Intl.DateTimeFormat("en-CA", {
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(first),
  );
  await expect(calendar.locator("th")).toHaveText([
    "Sun",
    "Mon",
    "Tue",
    "Wed",
    "Thu",
    "Fri",
    "Sat",
  ]);
  await expect(
    calendar.getByRole("columnheader", { name: "Thursday", exact: true }),
  ).toHaveCount(1);
  await expect(calendar.getByRole("heading")).toHaveCount(0);
  await expect(calendar).toHaveCSS("position", "sticky");
  expect(
    await calendar.evaluate(
      (element) =>
        element
          .querySelector("[data-calendar-controls]")!
          .getBoundingClientRect().bottom <=
        element.querySelector("table")!.getBoundingClientRect().top,
    ),
  ).toBe(true);
  await expect(
    calendar.locator(`[data-calendar-date="${date}"] a`),
  ).toHaveCount(1);
  await expect(link(orientation.id)).toHaveCount(0);
  await expect(
    calendar.locator(".event-calendar-dot, .event-calendar-extra-events"),
  ).toHaveCount(0);
  await expect(
    calendar.locator(`[data-calendar-date="${date}"] .event-calendar-circle`),
  ).toHaveCount(1);
  await expect(link(patrol.id)).toHaveAccessibleName(
    new RegExp(` · Patrol at ${patrol.event.meetingPoint}$`),
  );
  await expect(
    calendar.locator("td:not(:has(a))").first().locator("a"),
  ).toHaveCount(0);
  await card(patrol.id).evaluate((element: HTMLElement) => {
    element.addEventListener("animationstart", (event) => {
      if (event.target !== element) return;
      const bounds = element.getBoundingClientRect();
      const header = document.querySelector("header")!.getBoundingClientRect();
      element.dataset.highlightStartedInView = String(
        bounds.top >= header.bottom - 1 && bounds.top < innerHeight,
      );
    });
  });
  await link(patrol.id).focus();
  await page.keyboard.press("Enter");
  await expect(card(patrol.id)).toBeFocused();
  await expect(card(patrol.id)).toBeInViewport();
  await expect(card(patrol.id)).toHaveAttribute("data-calendar-highlight", "");
  expect(
    await card(patrol.id).evaluate(
      (element) => getComputedStyle(element).animationName,
    ),
  ).not.toBe("none");
  await expect(card(patrol.id)).toHaveAttribute(
    "data-highlight-started-in-view",
    "true",
  );
  expect(
    await calendar.evaluate((element) => {
      const gap =
        element.getBoundingClientRect().top -
        document.querySelector("header")!.getBoundingClientRect().bottom;
      return gap;
    }),
  ).toBeGreaterThanOrEqual(15);
  await expect(page).toHaveURL(
    new RegExp(`occurrence=${orientation.id}#event-${patrol.id}$`),
  );
  await expect(card(patrol.id)).not.toHaveAttribute(
    "data-calendar-highlight",
    "",
  );

  await expect(link(patrol.id)).toBeVisible();
  await expect(card(orientation.id)).toBeVisible();
  // Every date/event link must still target a real, visible card after navigation.
  expect(
    await calendar.locator("a").evaluateAll((links) =>
      links.every((link) => {
        const card = document.getElementById(
          (link as HTMLAnchorElement).hash.slice(1),
        );
        return card && !card.hidden;
      }),
    ),
  ).toBe(true);
  await page.goBack();
  await expect(link(patrol.id)).toBeVisible();
  await page.goForward();
  await expect(link(patrol.id)).toBeVisible();

  for (const width of [768, 375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(calendar).toHaveCSS("position", "static");
    const [calendarBounds, resultsBounds] = await Promise.all([
      calendar.boundingBox(),
      page.locator(".volunteer-event-results").boundingBox(),
    ]);
    expect(calendarBounds!.width).toBeCloseTo(resultsBounds!.width, 0);
    expect(calendarBounds!.x + calendarBounds!.width / 2).toBeCloseTo(
      resultsBounds!.x + resultsBounds!.width / 2,
      0,
    );
    expect(calendarBounds!.y + calendarBounds!.height).toBeLessThan(
      resultsBounds!.y,
    );
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
    ).toBe(false);
    await link(patrol.id).click();
    await expect(card(patrol.id)).toBeFocused();
    await expect(card(patrol.id)).toBeInViewport();
    expect(
      await card(patrol.id).evaluate(
        (element) => getComputedStyle(element).animationName,
      ),
    ).toBe("none");
    await expect(card(patrol.id)).toHaveCSS("outline-style", "solid");
  }

  // Paging changes the displayed month without selecting another event.
  const beforePaging = page.url();
  await calendar
    .getByRole("button", { name: "Next month", exact: true })
    .click();
  await expect(page).toHaveURL(beforePaging);
  await expect(card(patrol.id)).not.toHaveAttribute(
    "data-calendar-highlight",
    "",
  );
  await expect(link(distant.id)).toBeVisible();
  await expect(link(laterDistant.id)).toBeVisible();
  const start = await calendar.getAttribute("data-calendar-start");
  const version = async () => {
    const response = await page.request.get(`/events?occurrence=${distant.id}`);
    expect(response.ok()).toBe(true);
    const value = (await response.text()).match(
      new RegExp(
        `data-live-event="${distant.id}"[\\s\\S]*?name="version" value="(\\d+)"`,
      ),
    )?.[1];
    expect(value).toBeDefined();
    return Number(value);
  };
  const movedDate = laterDate;
  const moved = {
    ...distant.event,
    startsAt: vancouverInstant(`${movedDate}T20:00`),
  };
  await link(distant.id).focus();
  const updated = await page.request.post("/api/v1/events/action", {
    headers: { origin: baseURL! },
    data: {
      action: "save",
      id: distant.id,
      version: await version(),
      event: moved,
    },
  });
  expect(updated.status(), await updated.text()).toBe(200);
  await expect(
    calendar.locator(
      `[data-calendar-date="${movedDate}"] [data-calendar-event="${distant.id}"]`,
    ),
  ).toBeVisible({ timeout: 15_000 });
  await expect(
    calendar.locator(`[data-calendar-date="${movedDate}"] a`),
  ).toHaveCount(1);
  await expect(link(laterDistant.id)).toHaveCount(0);
  await expect(link(distant.id)).toBeFocused();
  await expect(calendar).toHaveAttribute("data-calendar-start", start!);
  // Cancelling waits for undo; make it now.
  const cancelled = await makeWaitingRequest(
    page.request,
    baseURL!,
    await page.request.post("/api/v1/events/action", {
      headers: { origin: baseURL! },
      data: {
        action: "cancel-event",
        id: distant.id,
        version: await version(),
      },
    }),
  );
  expect(cancelled.status(), await cancelled.text()).toBe(200);
  await expect(card(distant.id)).toHaveCount(0, { timeout: 15_000 });
  await expect(link(distant.id)).toHaveCount(0);
  await expect(link(laterDistant.id)).toBeVisible();
  await expect(link(laterDistant.id)).toHaveAccessibleName(
    new RegExp(
      ` · Orientation \\+ Patrol at ${laterDistant.event.meetingPoint}$`,
    ),
  );
  await expect(page).toHaveURL(
    new RegExp(`occurrence=${orientation.id}#event-${patrol.id}$`),
  );
  expect(documents).toEqual([]);
});

test("event calendar slides between months and follows horizontal swipes", async ({
  page,
  baseURL,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await (
    await openLocalAccountSwitcher(page)
  )
    .locator('[data-switch-user="local-fixture-user-robin"]')
    .click();
  await expect(
    page.getByRole("button", { name: "Create", exact: true }),
  ).toBeVisible();
  const today = vancouverInput(Date.now()).slice(0, 10);
  const response = await page.request.post("/api/v1/events/action", {
    headers: { origin: baseURL! },
    data: {
      action: "save",
      event: {
        includesOrientation: false,
        startsAt: vancouverInstant(
          `${addCalendarDays(calendarMonthStart(today, 1), 12)}T20:00`,
        ),
        meetingPoint: `Swipe ${crypto.randomUUID()}`,
        meetingPointUrl: "",
        spots: 10,
        open: true,
        hidden: false,
      },
    },
  });
  expect(response.status(), await response.text()).toBe(200);
  await page.goto("/volunteer");
  const calendar = page.locator("[data-event-calendar]");
  const days = calendar.locator("[data-calendar-days]");
  const current = calendarMonthStart(today);
  const next = calendarMonthStart(today, 1);
  await expect(calendar).toHaveAttribute("data-calendar-start", current);

  // The buttons slide the outgoing month away before the next one arrives.
  await calendar
    .getByRole("button", { name: "Next month", exact: true })
    .click();
  expect(
    await days.evaluate((element) => element.getAnimations().length),
  ).toBeGreaterThan(0);
  await expect(calendar).toHaveAttribute("data-calendar-start", next);
  await expect
    .poll(() => days.evaluate((element) => element.getAnimations().length))
    .toBe(0);

  const swipe = (dx: number, dy = 0) =>
    days.evaluate(
      (element, [dx, dy]) => {
        const box = element.getBoundingClientRect();
        const x = box.left + box.width / 2;
        const y = box.top + box.height / 2;
        const init = { pointerId: 7, pointerType: "touch", isPrimary: true };
        const target = element.querySelector("td")!;
        target.dispatchEvent(
          new PointerEvent("pointerdown", {
            ...init,
            bubbles: true,
            clientX: x,
            clientY: y,
          }),
        );
        for (let step = 1; step <= 5; step++)
          window.dispatchEvent(
            new PointerEvent("pointermove", {
              ...init,
              clientX: x + (dx * step) / 5,
              clientY: y + (dy * step) / 5,
            }),
          );
        window.dispatchEvent(
          new PointerEvent("pointerup", {
            ...init,
            clientX: x + dx,
            clientY: y + dy,
          }),
        );
      },
      [dx, dy],
    );

  // Short and vertical drags keep the month; a long rightward swipe goes back.
  await swipe(20);
  await swipe(10, 120);
  await expect(calendar).toHaveAttribute("data-calendar-start", next);
  await swipe(120);
  await expect(calendar).toHaveAttribute("data-calendar-start", current);
  await swipe(-120);
  await expect(calendar).toHaveAttribute("data-calendar-start", next);
  await expect
    .poll(() => days.evaluate((element) => element.style.transform))
    .toBe("");
});

test("View as has a button for every seeded profile and supports keyboard switching on mobile", async ({
  page,
}) => {
  for (const width of [1280, 375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    const profiles = await openLocalAccountSwitcher(page);
    await expect(profiles.getByRole("combobox")).toHaveCount(0);
    for (const key of [
      "alex",
      "casey",
      "dana",
      "jamie",
      "robin",
      "sam",
      "first-sign-in",
    ]) {
      const profile = profiles.locator(
        `[data-switch-user="local-fixture-user-${key}"]`,
      );
      await expect(profile).toBeVisible();
      await expect(profile).toBeEnabled();
      await expect(profile).toContainText(`${key}.local@example.org`);
    }
    await expect(
      profiles.getByRole("button", { name: "Visitor", exact: true }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
    ).toBe(false);
    await page
      .getByRole("button", { name: "Close DEV panel", exact: true })
      .click();
  }
  const profiles = await openLocalAccountSwitcher(page);
  const robin = profiles.locator(
    '[data-switch-user="local-fixture-user-robin"]',
  );
  await robin.focus();
  await robin.press("Enter");
  await page
    .getByRole("button", { name: "Open navigation", exact: true })
    .click();
  await expect(
    page
      .getByRole("navigation", { name: "Mobile navigation" })
      .getByRole("button", { name: "Manage", exact: true }),
  ).toHaveCount(0);
  await expect(
    page
      .getByRole("navigation", { name: "Mobile navigation" })
      .getByRole("link", { name: "Volunteers", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expectSelectedLocalAccount(page, "local-fixture-user-robin");
});

test("profile buttons disable during switching and recover without changing selection on failure", async ({
  page,
}) => {
  const profiles = await openLocalAccountSwitcher(page);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/v1/auth/dev/switch-user", async (route) => {
    await gate;
    await route.fulfill({
      status: 503,
      json: { message: "Try switching again." },
    });
  });
  const robin = profiles.locator(
    '[data-switch-user="local-fixture-user-robin"]',
  );
  const visitor = profiles.getByRole("button", {
    name: "Visitor",
    exact: true,
  });
  try {
    await robin.click();
    await expect(profiles).toHaveAttribute("aria-busy", "true");
    await expect(robin).toBeDisabled();
    await expect(visitor).toBeDisabled();
  } finally {
    release();
  }
  await expect(page.locator("[data-switch-message]")).toHaveText(
    "Try switching again.",
  );
  await expect(profiles).toHaveAttribute("aria-busy", "false");
  await expect(robin).toBeEnabled();
  await expect(visitor).toBeEnabled();
  await expect(visitor).toHaveAttribute("aria-pressed", "true");
  await expect(robin).toHaveAttribute("aria-pressed", "false");
});

test("View as lists actual D1 users and switching to Visitor ends only the current session", async ({
  page,
  request,
  baseURL,
}) => {
  const user = await createLocalAccount(request, baseURL!);
  const independent = await request.get("/api/v1/auth/get-session");
  const independentSession: { session: { id: string } } =
    await independent.json();
  await page.reload();
  const profiles = await openLocalAccountSwitcher(page);
  const profile = profiles.locator(`[data-switch-user="${user.id}"]`);
  await expect(profile).toContainText(user.email);
  await expect(page.locator("[data-account-menu]")).toHaveCount(0);
  await profile.click();
  await expect(page.locator("[data-account-menu]")).toBeVisible();
  await expectSelectedLocalAccount(page, user.id);
  const selected = await page.request.get("/api/v1/auth/get-session");
  const selectedSession: { user: { id: string }; session: { id: string } } =
    await selected.json();
  expect(selectedSession.user.id).toBe(user.id);
  expect(selectedSession.session.id).not.toBe(independentSession.session.id);
  await (
    await openLocalAccountSwitcher(page)
  )
    .getByRole("button", { name: "Visitor", exact: true })
    .click();
  await expect(page).toHaveURL(/\/volunteer\/?$/);
  await expect(page.locator("[data-account-menu]")).toHaveCount(0);
  expect(
    await (await page.request.get("/api/v1/auth/get-session")).json(),
  ).toBeNull();
  expect(
    (await (await request.get("/api/v1/auth/get-session")).json()).session.id,
  ).toBe(independentSession.session.id);
});

test("View as can choose a D1 account without an application without changing it", async ({
  page,
  request,
  baseURL,
}) => {
  const user = await createLocalAccount(request, baseURL!, false);
  await page.reload();
  const profiles = await openLocalAccountSwitcher(page);
  const profile = profiles.locator(`[data-switch-user="${user.id}"]`);
  await profile.click();
  await expect(page).toHaveURL(/\/apply$/);
  await expect(
    page.getByRole("heading", {
      name: "Volunteer Application",
      level: 2,
      exact: true,
    }),
  ).toBeVisible();
  await expect(page.locator("[data-account-email]").first()).toHaveText(
    user.email,
  );
  await expect(page.locator('input[name="firstName"]')).toHaveValue("");
  await expectSelectedLocalAccount(page, user.id);

  await page.goto("/volunteer");
  const portal = page.locator("[data-event-browser]");
  await expect(
    page.getByRole("heading", { name: "Welcome", exact: true, level: 1 }),
  ).toBeVisible();
  await expect(
    page.getByText("Welcome to After Hours Outreach", { exact: true }),
  ).toHaveCount(0);
  await expect(portal.locator("[data-application-tracker]")).toBeVisible();
  await expect(
    portal
      .locator("[data-application-tracker]")
      .locator("xpath=preceding-sibling::*[1]"),
  ).toHaveText(
    "Thanks for your interest in volunteering. Please complete the steps below to complete your application.",
  );
  await expect(
    portal.getByRole("link", {
      name: "Complete form",
    }),
  ).toHaveAttribute("href", "/apply");
  const discord = portal.getByRole("link", { name: "Join Discord" });
  await expect(discord).toBeVisible();
  await expect(discord).toHaveAttribute("href", social.discord);
  await expect(
    portal.locator(
      "[data-application-pending], [data-live-event], [data-event-list], [data-event-save], [data-event-notifications]",
    ),
  ).toHaveCount(0);
  const navigation = page.locator('header a[href="/volunteer"]');
  await expect(navigation).toHaveCount(2);
  await expect(navigation).toHaveText(["Volunteer", "Volunteer"]);
  await page.goto("/events?type=orientation&occurrence=example");
  await expect(page).toHaveURL(
    /\/volunteer\?type=orientation&occurrence=example$/,
  );
  await page.getByRole("link", { name: "Complete form" }).click();
  await expect(page).toHaveURL(/\/apply$/);
});

test("account navigation and profile controls are usable on desktop and mobile", async ({
  page,
  baseURL,
}) => {
  const user = await createLocalAccount(page.request, baseURL!);
  await page.reload();
  for (const width of [1280, 375, 320]) {
    await page.setViewportSize({ width, height: 812 });
    const menu = page.locator(
      width < 1024 ? "[data-mobile-account]" : "[data-account-menu]",
    );
    if (width < 1024) {
      await page
        .getByRole("button", { name: "Open navigation", exact: true })
        .click();
      await expect(menu.locator("[data-account-menu-name]")).toHaveText(
        `${user.name} V.`,
      );
    } else {
      await expect(menu.locator("summary")).toHaveAccessibleName(
        `Account for ${user.name} V.`,
      );
      await menu.locator("summary").click();
    }
    await expect(menu).toContainText(user.email);
    await menu.getByRole("link", { name: "Account", exact: true }).click();
    await expect(page).toHaveURL(/\/volunteer\/account$/);
    await expect(
      page.getByRole("heading", { name: "Account", level: 1, exact: true }),
    ).toBeVisible();
    const form = page.locator("[data-account-profile]");
    await expect(form.locator("[data-profile-editor]")).toBeVisible();
    await expect(form.locator('[name="preferredName"]')).toBeHidden();
    await expect(
      form.locator('[data-profile-answer="preferredName"] dd'),
    ).toHaveText(sampleAnswers.preferredName);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
    ).toBe(false);
    await page.getByRole("button", { name: "Edit personal info" }).click();
    await expect(form.getByRole("heading", { level: 3 })).toHaveText([
      "Personal info",
      "Emergency contact",
      "Team interests",
      "Training and safety",
    ]);
    await expect(
      form.getByRole("group", { name: "Personal statement", exact: true }),
    ).toHaveCount(0);
    const name = page.getByLabel("Preferred first name", { exact: false });
    await expect(name).toHaveValue(sampleAnswers.preferredName);
    await expect(name).toBeEditable();
    for (const heading of await form.getByRole("heading", { level: 3 }).all()) {
      await expect(heading).toHaveCSS(
        "font-size",
        width < 768 ? "18px" : "20px",
      );
      await expect(heading).toHaveCSS("font-weight", "700");
      // Dividers separate whole sections, not a heading from its answers.
      await expect(heading.locator("..")).toHaveCSS(
        "border-bottom-width",
        "0px",
      );
    }
    const sections = await form.locator(".volunteer-profile-section").all();
    for (const section of sections.slice(1))
      await expect(section).toHaveCSS("border-top-width", "1px");
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Edit emergency contact" }).click();
    const emergencyContact = page.getByRole("group", {
      name: "Emergency contact",
      exact: true,
    });
    await expect(emergencyContact).toBeVisible();
    await expect(emergencyContact.locator("input")).toHaveCount(3);
    for (const field of [
      "emergencyName",
      "emergencyPhone",
      "emergencyRelationship",
    ] as const)
      await expect(
        emergencyContact.locator(`input[name="${field}"]`),
      ).toHaveValue(sampleAnswers[field]);
    // A later profile section starts with the divider above it.
    await expect(emergencyContact).toHaveCSS("border-top-width", "1px");
    await expect(emergencyContact).toHaveCSS("padding", "32px 0px 0px");
    const emergencyGrid = emergencyContact.locator(".volunteer-fields");
    await expect(emergencyGrid).toBeVisible();
    expect(
      await emergencyGrid.evaluate(
        (element) =>
          getComputedStyle(element).gridTemplateColumns.split(" ").length,
      ),
    ).toBe(1);
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Edit team interests" }).click();
    const teamGrid = form.locator(".volunteer-team-options");
    await expect(teamGrid).toBeVisible();
    expect(
      await teamGrid.evaluate(
        (element) =>
          getComputedStyle(element).gridTemplateColumns.split(" ").length,
      ),
    ).toBe(1);
    const medic = form.getByLabel("Medic", { exact: true });
    await medic.check();
    const certifications = form.locator("[data-medic-certifications]");
    await expect(certifications).toBeVisible();
    expect(
      await certifications
        .locator(".volunteer-certification-options")
        .evaluate(
          (element) =>
            getComputedStyle(element).gridTemplateColumns.split(" ").length,
        ),
    ).toBe(1);
    const certificationOptions = certifications.locator(
      ".volunteer-certification-options > label",
    );
    await expect(certificationOptions).toHaveCount(6);
    for (const option of await certificationOptions.all()) {
      // Choices are selectable cards.
      await expect(option).toHaveCSS("align-items", "flex-start");
      await expect(option).toHaveCSS("background-color", "rgb(12, 13, 16)");
      await expect(option).toHaveCSS("padding-inline-start", "10px");
      await expect(option).toHaveCSS("padding-inline-end", "10px");
      await expect(option).toHaveCSS("border-top-width", "1px");
    }
    await certifications
      .getByText(
        "Respiratory Therapist (RT) / Nurse Practitioner (NP) / Physician",
        { exact: true },
      )
      .click();
    const practitioner = certifications.getByRole("radio", {
      name: "Respiratory Therapist (RT) / Nurse Practitioner (NP) / Physician",
      exact: true,
    });
    await expect(practitioner).toBeChecked();
    await certifications
      .getByRole("radio", { name: "Other", exact: true })
      .check();
    const otherTraining = certifications.locator(
      'label:has([value="other"]) + [data-other-training]',
    );
    await expect(otherTraining).toBeVisible();
    await expect(otherTraining.locator("label")).toHaveClass("sr-only");
    await expect(otherTraining.locator("label")).toHaveCSS(
      "position",
      "absolute",
    );
    await expect(otherTraining.locator(".volunteer-help")).toHaveCount(0);
    await expect(
      otherTraining.getByRole("textbox", {
        name: "Other training and experience",
        exact: true,
      }),
    ).toBeEditable();
    expect(
      await form.evaluate((element) => {
        const other = element
          .querySelector('[name="certifications"][value="other"]')!
          .closest("label")!;
        const details = element.querySelector("[data-other-training]")!;
        const expiry = element.querySelector("[data-certification-expiry]")!;
        return (
          details.getBoundingClientRect().top >=
            other.getBoundingClientRect().bottom &&
          expiry.getBoundingClientRect().top >=
            details.getBoundingClientRect().bottom
        );
      }),
    ).toBe(true);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
    ).toBe(false);
    await form.evaluate((element: HTMLFormElement) => element.reset());
    await form.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByRole("button", { name: "Edit personal info" }).click();
    const save = page
      .getByRole("button", { name: "Save", exact: true })
      .first();
    await expect(save).toBeDisabled();
    await name.fill("Unsaved layout draft");
    await expect(save).toBeEnabled();
    await name.fill(sampleAnswers.preferredName);
    await expect(save).toBeDisabled();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth > innerWidth,
      ),
    ).toBe(false);
    if (width < 1024)
      await page
        .getByRole("button", { name: "Open navigation", exact: true })
        .click();
    await page
      .getByRole("navigation", {
        name: width < 1024 ? "Mobile navigation" : "Primary navigation",
      })
      .getByRole("link", { name: "Volunteer", exact: true })
      .click();
    await expect(page).toHaveURL(/\/volunteer\/?$/);
  }
  await page
    .getByRole("button", { name: "Open navigation", exact: true })
    .click();
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await expect(page).toHaveURL(/\/volunteer\/sign-in$/);
  expect(
    await (await page.request.get("/api/v1/auth/get-session")).json(),
  ).toBeNull();
});

test("local account selection rejects cross-origin writes, unknown users and deleting manual presets", async ({
  page,
  baseURL,
}) => {
  const request = page.request;
  const user = await createLocalAccount(request, baseURL!);
  const response = await request.post("/api/v1/auth/dev/switch-user", {
    headers: { origin: "https://evil.example" },
    data: { userId: user.id },
  });
  expect(response.status()).toBe(403);
  const missingOrigin = await request.post("/api/v1/auth/dev/switch-user", {
    data: { userId: user.id },
  });
  expect(missingOrigin.status()).toBe(403);
  const crossSite = await request.get("/api/v1/auth/dev/users", {
    headers: { origin: "https://evil.example" },
  });
  expect(crossSite.status()).toBe(403);
  const unknown = await request.post("/api/v1/auth/dev/switch-user", {
    headers: { origin: baseURL! },
    data: { userId: "not-a-user" },
  });
  expect(unknown.status()).toBe(404);
  const presetIds = ["applied", "accepted", "inactive", "organizer"].map(
    (key) => `local-account-user-${key}`,
  );
  for (const userId of presetIds) {
    const deletion = await request.post("/api/v1/auth/dev/delete-user", {
      headers: { origin: baseURL! },
      data: { userId, confirm: true },
    });
    expect(deletion.status()).toBe(403);
    expect(await deletion.text()).toContain(
      "Manual preset accounts cannot be deleted.",
    );
  }
  for (const origin of ["https://evil.example", null]) {
    const deletion = await request.post("/api/v1/auth/dev/delete-user", {
      headers: origin ? { origin } : undefined,
      data: { userId: user.id, confirm: true },
    });
    expect(deletion.status()).toBe(403);
  }
  for (const userId of ["not-a-user", "new-application"]) {
    const deletion = await request.post("/api/v1/auth/dev/delete-user", {
      headers: { origin: baseURL! },
      data: { userId, confirm: true },
    });
    expect(deletion.status()).toBe(404);
  }
  const referenced = await request.post("/api/v1/auth/dev/delete-user", {
    headers: { origin: baseURL! },
    data: { userId: "local-fixture-user-robin", confirm: true },
  });
  expect(referenced.status()).toBe(409);
  expect(await referenced.text()).toContain("referenced by organizer records");
  const unconfirmed = await request.post("/api/v1/auth/dev/delete-user", {
    headers: { origin: baseURL! },
    data: { userId: user.id },
  });
  expect(unconfirmed.status()).toBe(400);
  expect(
    (await (await request.get("/api/v1/auth/get-session")).json()).user.id,
  ).toBe(user.id);
  // Manual presets are opt-in fixtures; runtime tests cover their persisted records.
  await page.route("**/api/v1/auth/dev/users", async (route) => {
    const response = await route.fetch();
    const listing = await response.json();
    // Each listed account carries its state for the status line.
    const state = {
      ...listing.users[0].state,
      submittedAt: null,
      hasDraft: false,
    };
    await route.fulfill({
      json: {
        ...listing,
        users: [
          ...listing.users,
          ...presetIds.map((id) => ({
            id,
            name: "Renamed preset",
            email: `${id}@example.invalid`,
            role: "volunteer",
            state,
          })),
          {
            id: "local-account-user-not-applied",
            name: "Not applied",
            email: "not-applied.local@example.org",
            role: "volunteer",
            state,
          },
        ],
      },
    });
  });
  await page.reload();
  const profiles = await openLocalAccountSwitcher(page);
  for (const id of presetIds) {
    await expect(profiles.locator(`[data-switch-user="${id}"]`)).toBeEnabled();
    await expect(profiles.locator(`[data-delete-user="${id}"]`)).toHaveCount(0);
  }
  await expect(
    profiles.locator('[data-delete-user="local-account-user-not-applied"]'),
  ).toBeVisible();
  await expect(
    profiles.locator('[data-delete-user="local-fixture-user-robin"]'),
  ).toBeVisible();
  await expect(
    profiles.locator(
      '[data-delete-user="new-application"], [data-delete-user=""]',
    ),
  ).toHaveCount(0);
  const remove = profiles.locator(`[data-delete-user="${user.id}"]`);
  await expect(remove).toBeVisible();
  // Deletion asks for a second click on the same button.
  await remove.click();
  await expect(remove).toHaveAttribute("data-delete-confirming", "");
  await remove.click();
  await expect(page).toHaveURL(/\/volunteer$/);
  expect(
    await (await request.get("/api/v1/auth/get-session")).json(),
  ).toBeNull();
});

test("View as simulates a verified factor without changing the user's real role or enrollment", async ({
  page,
  request,
  baseURL,
}) => {
  const user = await signInLocalAuthenticatorAccount(request, baseURL!);
  await page.reload();
  const profiles = await openLocalAccountSwitcher(page);
  const profile = profiles.locator(`[data-switch-user="${user.id}"]`);
  await profile.click();
  await expect(page.locator("[data-account-menu]")).toBeVisible();
  await expectSelectedLocalAccount(page, user.id);
  const current = await page.request.get("/api/v1/auth/get-session");
  const session = await current.json();
  expect(session.user.id).toBe(user.id);
  expect(session.user.role).toBe(user.role);
  expect(session.user.twoFactorEnabled).toBe(true);
  expect(session.session.twoFactorVerified).toBe(true);
  await expect(page.locator("[data-volunteer-menu]")).toBeHidden();
});
