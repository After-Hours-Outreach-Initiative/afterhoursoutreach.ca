import { makeWaitingRequest } from "./pending-action";
import {
  expect,
  type APIRequestContext,
  type Locator,
  type Page,
} from "@playwright/test";
import { fillDateInput } from "./date-input";

export async function fillApplicationField(
  scope: Page | Locator,
  name: string,
  value: string,
) {
  if (
    !["birthDate", "certificationIssued", "certificationExpiry"].includes(name)
  ) {
    await scope.locator(`[name="${name}"]`).fill(value);
    return;
  }
  await fillDateInput(scope, name, value);
}

export async function openLocalAccountSwitcher(page: Page) {
  await page.locator("[data-account-switcher][data-ready]").waitFor({
    state: "attached",
  });
  await page.getByRole("button", { name: "DEV panel", exact: true }).click();
  const dialog = page.getByRole("dialog", {
    name: "DEV panel",
    exact: true,
  });
  await expect(dialog).toBeVisible();
  // Keep the locator usable for selection assertions after navigation closes the dialog.
  const profiles = page.locator("[data-account-switcher] [data-view-as]");
  await expect(profiles).toBeVisible();
  await expect(profiles).toHaveAttribute("aria-busy", "false");
  await expect(
    profiles.getByRole("button", { name: "Visitor", exact: true }),
  ).toBeEnabled();
  return profiles;
}

/** The DEV panel lists accounts only once opened, so reopen it to check the
 * selected account after a switch reloads the page. */
export async function expectSelectedLocalAccount(page: Page, userId: string) {
  const profiles = await openLocalAccountSwitcher(page);
  await expect(
    profiles.locator(`[data-switch-user="${userId}"]`),
  ).toHaveAttribute("aria-pressed", "true");
  await page
    .getByRole("button", { name: "Close DEV panel", exact: true })
    .click();
}

export const sampleAnswers = {
  firstName: "Database",
  middleNames: "Test",
  lastName: "Volunteer",
  preferredName: "Database Test Volunteer",
  pronouns: "they/them",
  phone: "604-555-0100",
  birthDate: "1995-04-12",
  emergencyName: "Sample Contact",
  emergencyPhone: "604-555-0101",
  emergencyRelationship: "Friend",
  heardAboutUs: "A friend",
  heardAboutUsSources: ["friend-word-of-mouth"],
  heardAboutUsOther: "",
  motivation: "Sample answer",
  teams: ["outreach"],
  certification: "None",
  certifications: [],
  certificationIssued: "",
  certificationExpiry: "",
  experience: "None",
  training: ["none"],
  otherTraining: "",
  relevantExperience: ["none"],
  otherExperience: "",
  medicalConditions: "Sample private answer",
};

function localApplicationProgressScope(page: Page) {
  return (page.viewportSize()?.width ?? 1280) < 1024
    ? "[data-contents-menu]"
    : ".volunteer-contents-actions";
}

export function localApplicationSaveIndicator(page: Page) {
  return page.locator(
    `${localApplicationProgressScope(page)} [data-draft-save-indicator]`,
  );
}

export function localApplicationReviewButton(
  page: Page,
  placement: "progress" | "bottom" = "progress",
) {
  const scope =
    placement === "bottom"
      ? "[data-application-draft-actions]"
      : localApplicationProgressScope(page);
  return page.locator(`${scope} [data-application-review]`);
}

export async function reviewLocalApplication(page: Page) {
  if ((page.viewportSize()?.width ?? 1280) < 1024) {
    const tracker = page.locator("[data-application-contents]");
    const menu = tracker.locator("[data-contents-menu]");
    if (!(await menu.evaluate((element: HTMLDetailsElement) => element.open)))
      await menu.locator("summary").click();
  }
  await localApplicationReviewButton(page).click();
}

export async function submitLocalApplication(page: Page) {
  await reviewLocalApplication(page);
  await page.locator('[name="codeOfConductAccepted"]').check();
  await page
    .getByRole("button", { name: "Submit application", exact: true })
    .click();
}

export async function createLocalAccount(
  request: APIRequestContext,
  origin: string,
  applicationSubmitted = true,
) {
  const email = `ui-${crypto.randomUUID()}@example.org`;
  const bytes = crypto.getRandomValues(new Uint8Array(2));
  const headers = {
    origin,
    "cf-connecting-ip": `198.18.${bytes[0]}.${bytes[1]}`,
  };
  const challenge = await request.post(
    "/api/v1/auth/email-otp/send-verification-otp",
    {
      headers,
      data: { email, type: "sign-in" },
    },
  );
  expect(challenge.status(), await challenge.text()).toBe(200);
  const proof: { localEmail: { code: string } } = await challenge.json();
  const verified = await request.post("/api/v1/auth/sign-in/email-otp", {
    headers,
    data: { email, otp: proof.localEmail.code },
  });
  expect(verified.status(), await verified.text()).toBe(200);
  const current = await request.get("/api/v1/auth/get-session", { headers });
  const { user }: { user: { id: string } } = await current.json();
  if (applicationSubmitted) {
    const profile = await request.post("/api/v1/account/profile", {
      headers,
      data: {
        ...sampleAnswers,
        codeOfConductAccepted: true,
        applicationUserId: user.id,
        intent: "submit",
        draft: { revision: null, generation: null },
      },
    });
    expect(profile.status(), await profile.text()).toBe(200);
  }
  return { id: user.id, email, name: sampleAnswers.preferredName };
}

/** Use the existing enrolled fixture without reopening public authenticator setup. */
export async function signInLocalAuthenticatorAccount(
  request: APIRequestContext,
  origin: string,
) {
  const switched = await request.post("/api/v1/auth/dev/switch-user", {
    headers: { origin },
    data: { userId: "local-fixture-user-robin" },
  });
  expect(switched.status(), await switched.text()).toBe(200);
  const current = await request.get("/api/v1/auth/get-session");
  const { user } = (await current.json()) as {
    user: { id: string; role: string; twoFactorEnabled: boolean };
  };
  expect(user.twoFactorEnabled).toBe(true);
  return user;
}

export async function approveLocalApplication(
  organizer: APIRequestContext,
  origin: string,
  userId: string,
) {
  const profile = await organizer.get(`/applications/${userId}`);
  expect(profile.status(), await profile.text()).toBe(200);
  const version = (await profile.text()).match(
    /name="version" value="(\d+)"/,
  )?.[1];
  expect(version).toBeDefined();
  const requested = await organizer.post("/api/v1/organizer/action", {
    headers: { origin },
    data: {
      action: "status",
      userId,
      version: Number(version),
      active: true,
      applicationApproved: true,
      patrolApproved: false,
    },
  });
  const approved = await makeWaitingRequest(organizer, origin, requested);
  expect(approved.status(), await approved.text()).toBe(200);
  expect(((await approved.json()) as { status?: string }).status).not.toBe(
    "failed",
  );
}
