import { expect, test, type Page } from "@playwright/test";

const unexpectedRequests = new WeakMap<Page, string[]>();
const currentProfileState =
  '[data-og-volunteer] button, [data-application-mini-step][aria-current="step"] .application-progress-mini-title';
// Keep the preview visible while exercising its notification dialogs.
async function showPreview(page: Page) {
  await page
    .locator("[data-ui-profile-frame]")
    .evaluate((frame) => frame.scrollIntoView({ block: "end" }));
}
test.beforeEach(async ({ page, baseURL }) => {
  test.skip(
    !baseURL?.startsWith("http://"),
    "Local-development playground only.",
  );
  const forbidden: string[] = [];
  unexpectedRequests.set(page, forbidden);
  await page.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (
      url.origin !== new URL(baseURL!).origin ||
      url.pathname.startsWith("/api/")
    ) {
      forbidden.push(url.href);
      await route.abort();
    } else await route.continue();
  });
});
test.afterEach(async ({ page }) =>
  expect(unexpectedRequests.get(page) ?? []).toEqual([]),
);

test("organizer profile catalogue exposes every real profile state without accounts or APIs", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await page.goto("/dev/ui");
  await page
    .getByRole("navigation", { name: "Website parts" })
    .getByRole("link", { name: "Organizer profile", exact: true })
    .click();
  const preview = page.frameLocator("[data-ui-profile-frame]");
  await expect(
    page.getByRole("combobox", { name: "Presentation", exact: true }),
  ).toHaveCount(0);
  const states: Record<string, string> = {
    "naloxone-pending": "Naloxone 101",
    "ready-for-review": "Application review",
    rejected: "Application review",
    "medic-applicant": "Application review",
    accepted: "Mark as OG volunteer",
    "patrol-booked": "Mark as OG volunteer",
    "patrol-attended": "Mark as OG volunteer",
    "medic-new-volunteer": "Mark as OG volunteer",
    "outreach-volunteer": "",
    medic: "",
    inactive: "",
    organizer: "",
    "volunteer-seen-by-director": "",
    "director-seen-by-director": "",
    "historic-approval": "Mark as OG volunteer",
    "legacy-application": "",
    "profile-updated": "",
    "legacy-patrol": "Unmark as OG volunteer",
  };
  await expect(page.locator("[data-ui-profile-scenario]")).toHaveCount(18);
  for (const [id, step] of Object.entries(states)) {
    await page.locator(`[data-ui-profile-scenario="${id}"]`).click();
    await expect(
      preview.locator("[data-ui-organizer-preview]"),
    ).toHaveAttribute("data-ui-scenario", id);
    // Someone past their first patrol has no new or OG status to change.
    await expect(preview.locator(currentProfileState)).toHaveText(
      step ? [step] : [],
    );
    await expect(
      preview.locator("[data-volunteer-profile-overview] h2"),
    ).toHaveText("Alex Jordan Rivera");
    await expect(
      preview.locator(
        '[data-volunteer-profile-panel="application"] .application-progress-mini-title',
      ),
    ).toHaveText(["Application form", "Naloxone 101", "Application review"]);
    const application = preview.locator(
      '[data-volunteer-profile-panel="application"]',
    );
    await expect(
      application.locator("details, form, [data-application-approved-by]"),
    ).toHaveCount(0);
    await expect(
      application.getByRole("link", { name: "View application", exact: true }),
    ).toHaveAttribute("href", "/applications/ui-fictional-volunteer");
    for (const time of await application.locator("time").all()) {
      await expect(time).toHaveAttribute("datetime", /T.*Z$/);
      await expect(time).toHaveText(/\d{1,2}:\d{2}/);
    }
    if (id === "historic-approval")
      await expect(
        application.locator('[data-application-mini-step="review"]'),
      ).toContainText("Date and time not recorded");
    await expect(page.locator("[data-ui-profile-state]")).toContainText(
      `"scenario": "${id}"`,
    );
    await expect(preview.locator("[data-volunteer-profile]")).toBeVisible();
    await expect(
      preview.getByRole("dialog", { name: "Volunteer profile", exact: true }),
    ).toHaveCount(0);
  }
  await page.getByRole("searchbox", { name: "Find a state" }).fill("medic");
  await expect(page.locator("[data-ui-profile-scenario]:visible")).toHaveCount(
    3,
  );
  await page
    .getByRole("searchbox", { name: "Find a state" })
    .fill("no-such-state");
  await expect(page.getByText("No matching states.")).toBeVisible();
  await page.getByRole("searchbox", { name: "Find a state" }).fill("");
  await page
    .getByRole("combobox", { name: "Viewport width" })
    .selectOption("375");
  await page.reload();
  await expect(
    page.getByRole("combobox", { name: "Viewport width" }),
  ).toHaveValue("375");
  await expect(preview.locator(currentProfileState)).toHaveText(
    "Unmark as OG volunteer",
  );
});

test("current profiles hide unselected medic details and empty optional answers", async ({
  page,
}) => {
  for (const scenario of ["outreach-volunteer", "medic"]) {
    for (const content of ["standard", "long"]) {
      await page.goto(
        `/dev/ui/organizer-profile?scenario=${scenario}&content=${content}`,
      );
      const preview = page.frameLocator("[data-ui-profile-frame]");
      const labels = preview.locator(
        '[data-volunteer-profile-panel="profile"] dt:visible',
      );
      for (const label of [
        "Highest medical certification or licence",
        "Certification expiry date",
      ])
        await expect(
          labels.filter({ hasText: new RegExp(`^${label}$`) }),
        ).toHaveCount(scenario === "medic" ? 1 : 0);
      await expect(
        labels.filter({ hasText: /^Other training and experience$/ }),
      ).toHaveCount(0);
      for (const label of [
        "Other relevant training",
        "Other relevant experience",
      ])
        await expect(
          labels.filter({ hasText: new RegExp(`^${label}$`) }),
        ).toHaveCount(content === "long" ? 1 : 0);
      await expect(
        labels.filter({ hasText: /^Relevant training$/ }),
      ).toBeVisible();
      await expect(
        labels.filter({ hasText: /^Relevant experience$/ }),
      ).toBeVisible();
    }
  }
});

test("organizer profiles omit empty middle names but retain provided names", async ({
  page,
}) => {
  for (const scenario of ["ready-for-review", "profile-updated"]) {
    for (const content of ["minimal", "standard"]) {
      await page.goto(
        `/dev/ui/organizer-profile?scenario=${scenario}&content=${content}`,
      );
      const preview = page.frameLocator("[data-ui-profile-frame]");
      await expect(preview.locator("[data-volunteer-profile]")).toBeVisible();
      const middleNames = preview
        .locator("dt")
        .filter({ hasText: /^Middle name\(s\)$/ });
      const expected =
        content === "minimal" || scenario === "ready-for-review" ? 0 : 1;
      await expect(middleNames).toHaveCount(expected);
      await expect(middleNames.locator("+ dd")).toHaveText(
        Array(expected).fill("Jordan"),
      );
    }
  }
});

test("switching profile states preserves preview scrolling and reset starts at the top", async ({
  page,
}) => {
  await page.goto(
    "/dev/ui/organizer-profile?scenario=outreach-volunteer&height=600",
  );
  const preview = page.frameLocator("[data-ui-profile-frame]");
  const document = preview.locator("html");
  await expect(preview.locator("[data-volunteer-profile]")).toBeVisible();
  await document.evaluate((element) => {
    element.setAttribute("data-test-document", "preserved");
    window.scrollTo({ top: 900, behavior: "instant" });
  });
  await expect.poll(() => document.evaluate(() => window.scrollY)).toBe(900);

  for (const id of ["medic", "organizer", "inactive"]) {
    await page.locator(`[data-ui-profile-scenario="${id}"]`).click();
    await expect(
      preview.locator("[data-ui-organizer-preview]"),
    ).toHaveAttribute("data-ui-scenario", id);
    await expect.poll(() => document.evaluate(() => window.scrollY)).toBe(900);
    await expect(document).toHaveAttribute("data-test-document", "preserved");
  }

  await page
    .getByRole("button", { name: "Reset preview", exact: true })
    .click();
  await expect(page.locator("[data-ui-profile-frame]")).not.toHaveAttribute(
    "aria-busy",
    "true",
  );
  await expect.poll(() => document.evaluate(() => window.scrollY)).toBe(0);
  await expect(document).toHaveAttribute("data-test-document", "preserved");
});

test("state changes keep the current preview painted until its replacement is ready", async ({
  page,
}) => {
  await page.goto(
    "/dev/ui/organizer-profile?scenario=outreach-volunteer&height=600",
  );
  const preview = page.frameLocator("[data-ui-profile-frame]");
  const root = preview.locator("[data-ui-organizer-preview]");
  await expect(root).toHaveAttribute("data-ui-scenario", "outreach-volunteer");
  const documents: string[] = [];
  page.on("request", (request) => {
    if (
      request.isNavigationRequest() &&
      new URL(request.url()).pathname.endsWith("/organizer-profile/preview")
    )
      documents.push(request.url());
  });
  let release!: () => void;
  let requested!: () => void;
  const responseHeld = new Promise<void>((resolve) => (release = resolve));
  const requestStarted = new Promise<void>((resolve) => (requested = resolve));
  await page.route("**/dev/ui/organizer-profile/preview?**", async (route) => {
    if (
      new URL(route.request().url()).searchParams.get("scenario") === "medic"
    ) {
      requested();
      await responseHeld;
    }
    await route.continue();
  });
  await preview
    .locator("html")
    .evaluate(() => window.scrollTo({ top: 900, behavior: "instant" }));
  await page.locator('[data-ui-profile-scenario="medic"]').click();
  await requestStarted;
  await expect(page.locator("[data-ui-profile-frame]")).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await expect(root).toHaveAttribute("data-ui-scenario", "outreach-volunteer");
  await expect(preview.locator("[data-volunteer-profile]")).toBeVisible();
  expect(await preview.locator("html").evaluate(() => window.scrollY)).toBe(
    900,
  );
  release();
  await expect(root).toHaveAttribute("data-ui-scenario", "medic");
  await expect
    .poll(() => preview.locator("html").evaluate(() => window.scrollY))
    .toBe(900);
  expect(documents).toEqual([]);
});

test("failed state changes retain the existing preview and can be retried", async ({
  page,
}) => {
  await page.goto("/dev/ui/organizer-profile?scenario=outreach-volunteer");
  const preview = page.frameLocator("[data-ui-profile-frame]");
  const root = preview.locator("[data-ui-organizer-preview]");
  await expect(root).toHaveAttribute("data-ui-scenario", "outreach-volunteer");
  await page.route("**/dev/ui/organizer-profile/preview?**", async (route) => {
    if (new URL(route.request().url()).searchParams.get("scenario") === "medic")
      await route.abort();
    else await route.continue();
  });
  await page.locator('[data-ui-profile-scenario="medic"]').click();
  await expect(page.locator("[data-ui-profile-status]")).toHaveText(
    "Preview could not be updated. Try again.",
  );
  await expect(root).toHaveAttribute("data-ui-scenario", "outreach-volunteer");
  await expect(preview.locator("[data-volunteer-profile]")).toBeVisible();
  await page.unroute("**/dev/ui/organizer-profile/preview?**");
  await page.locator('[data-ui-profile-scenario="medic"]').click();
  await expect(root).toHaveAttribute("data-ui-scenario", "medic");
});

test("real organizer controls simulate success, errors and pending saves", async ({
  page,
}) => {
  await page.goto("/dev/ui/organizer-profile?scenario=accepted&latency=0");
  const preview = page.frameLocator("[data-ui-profile-frame]");
  const button = preview.locator("[data-og-volunteer] button");
  await expect(button).toBeEnabled();
  await showPreview(page);
  await expect(button).toHaveText("Mark as OG volunteer");
  await button.click();
  await expect(button).toHaveText("Unmark as OG volunteer");
  for (const [outcome, error] of [
    ["failure", "The change could not be saved."],
    ["conflict", "This volunteer's status changed."],
  ]) {
    await page
      .getByRole("combobox", { name: "Action result" })
      .selectOption(outcome);
    await showPreview(page);
    await button.click();
    await expect(preview.getByRole("alert")).toContainText(error);
    await expect(button).toHaveText("Unmark as OG volunteer");
  }
  await page
    .getByRole("combobox", { name: "Action result" })
    .selectOption("pending");
  await showPreview(page);
  await button.click();
  await expect(preview.locator("[data-og-volunteer]")).toHaveAttribute(
    "aria-busy",
    "true",
  );
  await expect(page.locator("[data-ui-profile-status]")).toContainText(
    "saving",
  );
  await page
    .getByRole("button", { name: "Reset preview", exact: true })
    .click();
  await expect(button).toBeEnabled();
  await expect(button).toHaveText("Mark as OG volunteer");
});

test("directors change volunteers' roles but not who has full access", async ({
  page,
}) => {
  const role = (name: string) =>
    page.getByRole("checkbox", { name, exact: true });
  const save = page.getByRole("button", { name: "Save roles", exact: true });
  const deactivate = page.getByRole("button", {
    name: "Deactivate account",
    exact: true,
  });
  const open = (scenario: string) =>
    page.goto(
      `/dev/ui/organizer-profile/preview?scenario=${scenario}&latency=0`,
    );

  await open("volunteer-seen-by-director");
  for (const name of ["Team lead", "Operations"])
    await expect(role(name)).toBeEnabled();
  for (const name of ["Director", "Developer"])
    await expect(role(name)).toBeDisabled();
  await expect(save).toBeEnabled();
  await expect(deactivate).toBeEnabled();

  await open("director-seen-by-director");
  await expect(role("Director")).toBeChecked();
  for (const name of ["Director", "Developer", "Team lead", "Operations"])
    await expect(role(name)).toBeDisabled();
  await expect(save).toHaveCount(0);
  await expect(deactivate).toHaveCount(0);
});

test("access email failures update only fictional state", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(
    "/dev/ui/organizer-profile?scenario=patrol-booked&latency=0&outcome=email-failure&viewport=375",
  );
  const preview = page.frameLocator("[data-ui-profile-frame]");
  await showPreview(page);
  const deactivate = preview.getByRole("button", {
    name: "Deactivate account",
    exact: true,
  });
  await deactivate.click();
  const confirm = preview.getByRole("dialog", {
    name: /^Deactivate .+'s account\?$/,
  });
  await expect(confirm).toContainText(
    "Their upcoming sign-up will be cancelled, and reactivating them won't bring it back.",
  );
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(deactivate).toBeEnabled();
  await deactivate.click();
  await confirm
    .getByRole("button", { name: "Deactivate", exact: true })
    .click();
  const saved = preview.getByRole("dialog", {
    name: "Volunteer access saved",
    exact: true,
  });
  await expect(saved).toContainText("change is saved");
  await saved.getByRole("button", { name: "Close" }).click();
  await expect(
    preview.getByRole("button", { name: "Reactivate account", exact: true }),
  ).toBeEnabled();
});

test("active status, and account roles can be changed through the real controls", async ({
  page,
}) => {
  await page.goto(
    "/dev/ui/organizer-profile?scenario=outreach-volunteer&latency=0",
  );
  const preview = page.frameLocator("[data-ui-profile-frame]");
  const save = async () => {
    await expect(page.locator("[data-ui-profile-status]")).toContainText(
      "Simulation: saved",
    );
  };
  await showPreview(page);
  await preview
    .getByRole("button", { name: "Deactivate account", exact: true })
    .click();
  const confirm = preview.getByRole("dialog", {
    name: /^Deactivate .+'s account\?$/,
  });
  await expect(confirm).toContainText("They have no upcoming sign-ups.");
  await confirm
    .getByRole("button", { name: "Deactivate", exact: true })
    .click();
  await save();
  await preview
    .getByRole("button", { name: "Reactivate account", exact: true })
    .click();
  await save();
  await expect(
    preview.getByRole("button", { name: "Deactivate account", exact: true }),
  ).toBeEnabled();
  await expect(
    preview.getByRole("checkbox", {
      name: "Email them about this change",
      exact: true,
    }),
  ).not.toBeChecked();
  await preview
    .getByRole("checkbox", { name: "Director", exact: true })
    .check();
  await preview
    .getByRole("checkbox", { name: "Developer", exact: true })
    .check();
  await preview
    .getByRole("button", { name: "Save roles", exact: true })
    .click();
  await save();
  await expect(page.locator("[data-ui-profile-state]")).toContainText(
    '"director": true',
  );
  for (const name of ["Director", "Developer"])
    await expect(
      preview.getByRole("checkbox", { name, exact: true }),
    ).toBeChecked();
  await expect(preview.locator("[data-og-volunteer]")).toHaveCount(0);
});

test("profile previews stay on the page at every viewport, including old dialog bookmarks", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await page.goto(
    "/dev/ui/organizer-profile?scenario=profile-updated&viewport=320&content=long&surface=dialog",
  );
  const preview = page.frameLocator("[data-ui-profile-frame]");
  for (const width of ["320", "375", "1440"]) {
    await page
      .getByRole("combobox", { name: "Viewport width" })
      .selectOption(width);
    await page
      .getByRole("combobox", { name: "Profile content" })
      .selectOption("long");
    await expect(preview.locator("[data-volunteer-profile]")).toBeVisible();
    await expect(
      preview.locator(
        "[data-profile-preview-content] > [data-volunteer-profile]",
      ),
    ).toBeVisible();
    await expect(
      preview.getByRole("dialog", { name: "Volunteer profile", exact: true }),
    ).toHaveCount(0);
    expect(
      await preview
        .locator("html")
        .evaluate(() => document.documentElement.scrollWidth > innerWidth),
    ).toBe(false);
    await page
      .getByRole("combobox", { name: "Loading state" })
      .selectOption("loading");
    await expect(
      preview.getByRole("status", { name: "" }).filter({ hasText: "Loading" }),
    ).toBeVisible();
    await page
      .getByRole("combobox", { name: "Loading state" })
      .selectOption("load-error");
    await expect(
      preview.getByText("Volunteer profile is temporarily unavailable.", {
        exact: true,
      }),
    ).toBeVisible();
    await page
      .getByRole("combobox", { name: "Loading state" })
      .selectOption("ready");
    await page
      .getByRole("combobox", { name: "Profile content" })
      .selectOption("minimal");
    await expect(
      preview.getByRole("heading", { name: "Alex Rivera", exact: true }),
    ).toBeVisible();
  }
});
