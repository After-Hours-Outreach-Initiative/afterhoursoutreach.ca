import assert from "node:assert/strict";
import { totpFromSetupKey } from "./helpers/totp";
import { afterEach, beforeEach, test, vi } from "vitest";
import { env } from "cloudflare:workers";
import {
  authBindingsForRequest,
  createAuth,
  type AuthBindings,
} from "../src/server/auth";
import { createSignInOTP } from "./helpers/email-otp";
import {
  codeOfConductError,
  codeOfConductVersion,
} from "../src/data/code-of-conduct";
import { certificationOptions, trainingOptions } from "../src/data/application";
import { viewVolunteerProfile } from "../src/server/db/volunteers";
import { accountContext } from "../src/server/db/access";
import { loadNaloxoneCompletion } from "../src/server/db/naloxone";
import { POST as confirmNaloxone } from "../src/pages/api/v1/account/naloxone";
import {
  emailBudgetKeys,
  hashAuthValue,
  limitEmailRequests,
  takeEmailBudget,
  takeRateLimit,
} from "../src/server/db/rate-limits";
import {
  sendEmailChangedNotice,
  sendSignInEmail,
  showsSignInEmail,
  type SignInEmail,
} from "../src/server/auth/services";
import { emailError, emailSender } from "./helpers/email-sender";
import { emailPolicy } from "../src/server/db/policy";
import {
  deliverNotifications,
  notificationNotice,
} from "../src/server/events/notifications";
import {
  countNotifications,
  queueNotification,
} from "../src/server/db/notifications";
import {
  loadProfile,
  loadSubmittedApplication,
  profileSchema,
  saveProfile as writeProfile,
} from "../src/server/db/profiles";
import {
  readJson,
  RequestError,
  requireSameOrigin,
  safeReturnTo,
} from "../src/server/http";

let bindings: AuthBindings;
let outbox: SignInEmail[];
let auth: ReturnType<typeof createAuth>;
const origin = "https://afterhoursoutreach.ca";

// These sequential validation/auth cases edit the profile just loaded. Explicit
// stale-baseline and first-submission races are exercised in d1.test.ts.
async function saveProfile(binding: Env["DB"], userId: string, input: unknown) {
  const baseline = await loadProfile(binding, userId);
  return writeProfile(
    binding,
    userId,
    input,
    baseline ? { intent: "edit", baseline } : { intent: "submit" },
  );
}

beforeEach(async () => {
  bindings = {
    DB: env.DB,
    APP_ENV: "production",
    AUTH_BASE_URL: origin,
    BETTER_AUTH_SECRET: "test-only-auth-secret-not-a-deployed-secret-123456789",
    EMAIL: emailSender(),
  };
  outbox = [];
  auth = createAuth(bindings, "192.0.2.1", {
    sendEmail: async (email) => {
      outbox.push(email);
    },
  });
});

afterEach(() => vi.useRealTimers());

function request(path: string, body?: object, cookie?: string) {
  return auth.handler(
    new Request(`${origin}/api/v1/auth${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        origin,
        "content-type": "application/json",
        ...(cookie ? { cookie } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    }),
  );
}

function cookies(response: Response) {
  return response.headers
    .getSetCookie()
    .filter((cookie) => !cookie.includes("Max-Age=0"))
    .map((cookie) => cookie.split(";")[0])
    .join("; ");
}

async function signIn(email = "volunteer@example.org") {
  const sent = await request("/email-otp/send-verification-otp", {
    email,
    type: "sign-in",
  });
  assert.equal(sent.status, 200, await sent.clone().text());
  const challenge = outbox.at(-1)!;
  const signedIn = await request("/sign-in/email-otp", {
    email: challenge.email,
    otp: challenge.code,
  });
  assert.equal(signedIn.status, 200, await signedIn.clone().text());
  return { response: signedIn, cookie: cookies(signedIn), challenge };
}

const answers = {
  firstName: "Sample",
  middleNames: "",
  lastName: "Volunteer",
  preferredName: "Sample Volunteer",
  pronouns: "they/them",
  phone: "604-555-0100",
  birthDate: "1995-04-12",
  emergencyName: "Sample Contact",
  emergencyPhone: "604-555-0101",
  emergencyRelationship: "Friend",
  heardAboutUs: "A friend",
  heardAboutUsSources: ["friend-word-of-mouth"],
  heardAboutUsOther: "",
  motivation: "Sample volunteering answer",
  teams: ["outreach"],
  certification: "None",
  certifications: [] as string[],
  certificationExpiry: "",
  experience: "None",
  training: ["none"],
  otherTraining: "",
  expiredFirstAidDetails: "",
  crisisInterventionDetails: "",
  relevantExperience: ["none"],
  otherExperience: "",
  medicalConditions: "Sample private answer",
};

test("Naloxone confirmation persists for its owner without changing the submitted application", async () => {
  bindings = { ...bindings, BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET };
  auth = createAuth(bindings, "192.0.2.1", {
    sendEmail: async (email) => {
      outbox.push(email);
    },
  });
  const { cookie } = await signIn();
  const context = () =>
    accountContext(env, new Request(origin, { headers: { cookie } }));
  const actor = (await context()).actor!;
  const invoke = (input: object, sessionCookie = cookie) =>
    confirmNaloxone({
      request: new Request(`${origin}/api/v1/account/naloxone`, {
        method: "POST",
        headers: {
          origin,
          "content-type": "application/json",
          cookie: sessionCookie,
        },
        body: JSON.stringify(input),
      }),
    } as Parameters<typeof confirmNaloxone>[0]);
  const confirmation = { userId: actor.id, completed: true };
  assert.equal((await invoke(confirmation, "")).status, 401);
  assert.equal(
    (await invoke({ ...confirmation, userId: "someone-else" })).status,
    403,
  );
  assert.equal((await invoke(confirmation)).status, 409); // Application comes first.
  await saveProfile(env.DB, actor.id, {
    ...answers,
    codeOfConductAccepted: true,
  });
  const original = await loadSubmittedApplication(env.DB, actor.id);
  assert.equal(await loadNaloxoneCompletion(env.DB, actor.id), null);

  const response = await invoke(confirmation);
  assert.equal(response.status, 200);
  const saved = (await response.json()) as {
    completedAt: number;
    message: string;
  };
  assert.equal(saved.message, "Completion saved to your account.");
  assert.ok(saved.completedAt > 0);
  assert.equal(
    await loadNaloxoneCompletion(env.DB, actor.id),
    saved.completedAt,
  );
  const retry = await invoke(confirmation);
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), saved);
  assert.deepEqual(await loadSubmittedApplication(env.DB, actor.id), original);

  // Reuse this account to exercise the organizer's separate review projection.
  await env.DB.prepare("UPDATE user SET role='organizer' WHERE id=?")
    .bind(actor.id)
    .run();
  const organizer = (await context()).actor!;
  assert.equal(
    (await viewVolunteerProfile(env.DB, organizer, actor.id))
      ?.naloxoneCompletedAt,
    saved.completedAt,
  );
});

test("simulated sign-in email preserves provider quota while hosted requests still enforce it", async () => {
  const start = Math.floor(Date.now() / 86_400_000) * 86_400_000;
  const key = await hashAuthValue(
    bindings.BETTER_AUTH_SECRET,
    `rate:send-total:86400000:${start}`,
  );
  await bindings.DB.prepare(
    "INSERT INTO auth_rate_limit (key, count, expires_at) VALUES (?, ?, ?)",
  )
    .bind(key, emailPolicy.dailyLimit, start + 86_400_000)
    .run();
  const local = createAuth({ ...bindings, APP_ENV: "local" }, "192.0.2.2");
  const response = await local.handler(
    new Request(`${origin}/api/v1/auth/email-otp/send-verification-otp`, {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ email: "local@example.org", type: "sign-in" }),
    }),
  );
  assert.equal(response.status, 200, await response.text());
  assert.equal(
    await bindings.DB.prepare("SELECT count FROM auth_rate_limit WHERE key=?")
      .bind(key)
      .first("count"),
    emailPolicy.dailyLimit,
  );
  const hosted = await request("/email-otp/send-verification-otp", {
    email: "hosted@example.org",
    type: "sign-in",
  });
  assert.equal(hosted.status, 429);
  assert.equal(outbox.length, 0);
});

test("local D1 event notifications never contact a provider, even with a real-shaped key", async () => {
  const { cookie } = await signIn();
  const current = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  assert.ok(current);
  const operation = crypto.randomUUID();
  await queueNotification(
    bindings.DB,
    operation,
    current.user.id,
    "Sample subject",
    "Sample body",
  ).run();
  const sender = emailSender();
  const result = await deliverNotifications(
    { ...bindings, APP_ENV: "local" },
    operation,
    sender,
  );
  assert.equal(sender.send.mock.calls.length, 0);
  assert.equal(result.sent, 1);
  assert.equal(result.failed, 0);
  assert.equal(result.pending, 0);
  assert.equal(
    (
      await bindings.DB.prepare(
        "SELECT status FROM event_notification WHERE operation_id=?",
      )
        .bind(operation)
        .first()
    )?.status,
    "local",
  );
});

test("rejected event email retries the original payload once, without exposing provider errors", async () => {
  const { cookie } = await signIn();
  const current = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  assert.ok(current);
  const operation = crypto.randomUUID();
  await queueNotification(
    bindings.DB,
    operation,
    current.user.id,
    "Sample subject",
    "Sample body",
  ).run();
  const rejected = emailSender(() => {
    throw emailError("E_EMAIL_SENDING_NOT_READY");
  });
  const failure = await deliverNotifications(bindings, operation, rejected);
  assert.equal(failure.unconfirmed, 0);
  assert.equal(failure.pending, 1);
  assert.doesNotMatch(
    JSON.stringify(failure),
    /PRIVATE PROVIDER BODY|volunteer@example.org/,
  );
  const accepted = emailSender((message) => {
    assert.equal(message.subject, "Sample subject");
    assert.doesNotMatch(String(message.text), /public branch preview/);
  });
  await Promise.all([
    deliverNotifications(
      {
        ...bindings,
        AUTH_BASE_URL:
          "https://another-branch-afterhoursoutreach-ca.ivanzheng9905.workers.dev",
      },
      operation,
      accepted,
    ),
    deliverNotifications(bindings, operation, accepted),
  ]);
  assert.equal(accepted.send.mock.calls.length, 1);
  assert.deepEqual(
    accepted.send.mock.calls[0][0],
    rejected.send.mock.calls[0][0],
    "Cross-branch retries must preserve the original sending payload",
  );
  assert.equal(
    (
      await bindings.DB.prepare(
        "SELECT status FROM event_notification WHERE operation_id=?",
      )
        .bind(operation)
        .first()
    )?.status,
    "sent",
  );
  await deliverNotifications(bindings, operation, accepted);
  assert.equal(accepted.send.mock.calls.length, 1);
});

test("an event email that may have been sent is never resent", async () => {
  const { cookie } = await signIn();
  const current = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  assert.ok(current);
  const operation = crypto.randomUUID();
  await queueNotification(
    bindings.DB,
    operation,
    current.user.id,
    "Sample subject",
    "Sample body",
  ).run();
  const result = await deliverNotifications(
    bindings,
    operation,
    emailSender(() => {
      throw emailError("E_INTERNAL_SERVER_ERROR");
    }),
  );
  assert.equal(result.unconfirmed, 1);
  assert.equal(result.pending, 0);
  assert.match(notificationNotice(result), /Contact the recipients directly/);
  const accepted = emailSender();
  const again = await deliverNotifications(bindings, operation, accepted);
  assert.equal(accepted.send.mock.calls.length, 0);
  assert.equal(again.unconfirmed, 1);
});

test("notifications share the sign-in sending budget and old pending mail is not blindly resent", async () => {
  const { cookie } = await signIn();
  const current = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  assert.ok(current);
  const operation = crypto.randomUUID();
  await queueNotification(
    bindings.DB,
    operation,
    current.user.id,
    "Sample subject",
    "Sample body",
  ).run();
  const start = Math.floor(Date.now() / 86_400_000) * 86_400_000;
  const key = await hashAuthValue(
    bindings.BETTER_AUTH_SECRET,
    `rate:send-total:86400000:${start}`,
  );
  await bindings.DB.prepare("UPDATE auth_rate_limit SET count=? WHERE key=?")
    .bind(emailPolicy.dailyLimit, key)
    .run();
  const sender = emailSender();
  assert.equal(
    (await deliverNotifications(bindings, operation, sender)).failed,
    1,
  );
  assert.equal(sender.send.mock.calls.length, 0);
  await bindings.DB.prepare(
    "UPDATE event_notification SET created_at=? WHERE operation_id=?",
  )
    .bind(Date.now() - 24 * 3_600_000, operation)
    .run();
  const expired = await deliverNotifications(bindings, operation, sender);
  assert.equal(expired.pending, 0);
  assert.equal(expired.expired, 1);
  assert.deepEqual(await countNotifications(bindings.DB, operation), {
    sent: 0,
    simulated: 0,
    pending: 0,
    unconfirmed: 0,
    expired: 1,
  });
  assert.equal(sender.send.mock.calls.length, 0);
});

test("auth uses the configured site origin or request URL without trusting forwarded hosts", () => {
  const base = { ...bindings, AUTH_BASE_URL: "" };
  for (const origin of [
    "https://afterhoursoutreach.ca",
    "https://test.example.org",
    "https://feature-login-afterhoursoutreach-ca.ivanzheng9905.workers.dev",
  ]) {
    const resolved = authBindingsForRequest(
      base,
      new Request(`${origin}/api/v1/auth/email-otp/send-verification-otp`, {
        headers: { "x-forwarded-host": "evil.example" },
      }),
    );
    assert.equal(resolved.AUTH_BASE_URL, origin);
    assert.equal(resolved.DB, base.DB);
  }
  assert.equal(base.AUTH_BASE_URL, "");
  assert.equal(
    authBindingsForRequest(bindings, new Request(origin)).AUTH_BASE_URL,
    origin,
  );
  for (const invalid of [
    "https://other.example.org",
    "http://afterhoursoutreach.ca",
  ]) {
    assert.throws(
      () => authBindingsForRequest(bindings, new Request(invalid)),
      RequestError,
    );
  }
  const local = {
    ...base,
    APP_ENV: "local",
    AUTH_BASE_URL: "http://localhost:4321",
  };
  // Runtime variables cannot turn a deployed build into local development.
  assert.throws(
    () => authBindingsForRequest(local, new Request("http://localhost:4321")),
    RequestError,
  );
});

test("real passwordless sign-in creates a verified volunteer and a host-only secure session", async () => {
  const { response, cookie, challenge } = await signIn("Volunteer@Example.org");
  assert.equal(
    ((await response.json()) as { next: string }).next,
    "/volunteer",
  );
  const header = response.headers.get("set-cookie")!;
  assert.match(header, /HttpOnly/i);
  assert.match(header, /Secure/i);
  assert.match(header, /SameSite=Lax/i);
  assert.match(header, /Max-Age=2592000/i);
  assert.doesNotMatch(header, /Domain=/i);
  assert.match(header, /aho\.session_token/);
  assert.doesNotMatch(header, /aho-preview/);
  const current = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  assert.equal(current?.user.email, "volunteer@example.org");
  assert.equal(current?.user.emailVerified, true);
  assert.equal(current?.user.role, "volunteer");
  assert.equal(current?.session.twoFactorVerified, false);
  const proof = new URLSearchParams(new URL(challenge.url).hash.slice(1));
  assert.equal(proof.get("otp"), challenge.code);
  assert.equal(proof.get("email"), challenge.email);
  assert.equal(proof.get("returnTo"), "/volunteer");
  assert.equal(new URL(challenge.url).search, "");
  assert.equal(
    (
      await request("/sign-in/email-otp", {
        email: proof.get("email"),
        otp: proof.get("otp"),
      })
    ).status,
    400,
  );
});

test.each(
  [
    { name: "new account", submitted: false },
    { name: "pending application" },
    { name: "approved but missing Naloxone 101", approved: true },
    {
      name: "completed application",
      approved: true,
      naloxone: true,
      next: "/events",
    },
    {
      name: "legacy patrol approval",
      approved: true,
      patrol: true,
      next: "/events",
    },
    {
      name: "inactive volunteer",
      approved: true,
      naloxone: true,
      active: false,
    },
    { name: "organizer", role: "organizer", next: "/events" },
    { name: "inactive organizer", role: "organizer", active: false },
  ].map((state) => ({
    role: "volunteer",
    submitted: true,
    approved: false,
    active: true,
    naloxone: false,
    patrol: false,
    next: "/volunteer",
    ...state,
  })),
)(
  "sign-in lands on $next for $name regardless of returnTo",
  async ({ role, submitted, approved, active, naloxone, patrol, next }) => {
    const email = "redirect@example.org";
    const initial = await signIn(email);
    const current = await auth.api.getSession({
      headers: new Headers({ cookie: initial.cookie }),
    });
    const id = current!.user.id;
    if (submitted)
      await saveProfile(bindings.DB, id, {
        ...answers,
        codeOfConductAccepted: true,
      });
    await bindings.DB.prepare(
      "INSERT INTO user (id, name, email, email_verified, role, created_at, updated_at) VALUES ('approver', 'Organizer', 'approver@example.org', 1, 'organizer', 0, 0)",
    ).run();
    await saveProfile(bindings.DB, "approver", {
      ...answers,
      codeOfConductAccepted: true,
    });
    await bindings.DB.prepare("UPDATE user SET role=? WHERE id=?")
      .bind(role, id)
      .run();
    if (submitted)
      await bindings.DB.prepare(
        "UPDATE volunteer_status SET registration_approved=?, patrol_approved=?, active=?, approved_by='approver', approved_at=0 WHERE user_id=?",
      )
        .bind(Number(approved), Number(patrol), Number(active), id)
        .run();
    if (naloxone)
      await bindings.DB.prepare(
        "UPDATE profile SET naloxone_completed_at=? WHERE user_id=?",
      )
        .bind(Date.now(), id)
        .run();
    for (const returnTo of [
      undefined,
      "/volunteer",
      "/events",
      "/applications",
      "https://evil.example",
    ]) {
      const proof = await createSignInOTP(
        bindings.DB,
        bindings.BETTER_AUTH_SECRET!,
        email,
      );
      const response = await request(
        `/sign-in/email-otp${returnTo ? `?${new URLSearchParams({ returnTo })}` : ""}`,
        proof,
      );
      assert.equal(response.status, 200, await response.clone().text());
      assert.equal(((await response.json()) as { next: string }).next, next);
    }
  },
);

test("link and code redemption race produces exactly one successful result", async () => {
  const proof = await createSignInOTP(
    bindings.DB,
    bindings.BETTER_AUTH_SECRET!,
    "race@example.org",
  );
  const results = await Promise.all([
    request("/sign-in/email-otp", proof),
    request("/sign-in/email-otp", proof),
  ]);
  assert.equal(results.filter((result) => result.ok).length, 1);
  assert.equal(
    (await bindings.DB.prepare("SELECT count(*) AS n FROM session").first())?.n,
    1,
  );
});

test("automatic email links require an unexpired signed requesting-browser binding before touching the OTP", async () => {
  const email = "browser-bound@example.org";
  const sent = await request(
    "/email-otp/send-verification-otp?returnTo=%2Fevents",
    {
      email,
      type: "sign-in",
    },
  );
  assert.equal(sent.status, 200);
  const cookie = cookies(sent);
  assert.match(cookie, /aho\.email_link/);
  const header = sent.headers.get("set-cookie")!;
  assert.match(header, /HttpOnly/i);
  assert.match(header, /Secure/i);
  assert.match(header, /SameSite=Lax/i);
  assert.match(header, /Max-Age=600/i);
  assert.doesNotMatch(header, /Domain=/i);
  const challenge = outbox.at(-1)!;
  assert.equal(
    new URLSearchParams(new URL(challenge.url).hash.slice(1)).get("returnTo"),
    "/volunteer",
  );
  const activation = new URLSearchParams(
    new URL(challenge.url).hash.slice(1),
  ).get("activation")!;
  assert.ok(activation);
  assert.equal(new URL(challenge.url).search, "");
  const activate = (binding = "", nonce = activation, address = email) =>
    auth.handler(
      new Request(`${origin}/api/v1/auth/sign-in/email-otp`, {
        method: "POST",
        headers: {
          origin,
          "content-type": "application/json",
          "x-email-link-activation": nonce,
          cookie: binding,
        },
        body: JSON.stringify({ email: address, otp: challenge.code }),
      }),
    );
  const readChallenge = () =>
    bindings.DB.prepare("SELECT * FROM verification WHERE identifier=?")
      .bind(`sign-in-otp-${email}`)
      .first();
  const original = await readChallenge();
  const budgets = (
    await bindings.DB.prepare("SELECT * FROM auth_rate_limit").all()
  ).results;
  for (const response of [
    await activate(), // A JS-enabled scanner has the entire link but no cookie.
    await activate(cookie + "forged"),
    await activate(cookie, crypto.randomUUID()),
    await activate(cookie, activation, "another@example.org"),
  ]) {
    assert.equal(response.status, 403);
    assert.equal(response.headers.get("set-cookie"), null);
    assert.equal(
      ((await response.json()) as { code: string }).code,
      "EMAIL_LINK_BROWSER_REQUIRED",
    );
  }
  // Enforce expiry on the server even if a client replays an expired cookie.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.now() + 600_001);
  assert.equal((await activate(cookie)).status, 403);
  vi.useRealTimers();
  assert.deepEqual(await readChallenge(), original);
  assert.deepEqual(
    (await bindings.DB.prepare("SELECT * FROM auth_rate_limit").all()).results,
    budgets,
  );
  const signedIn = await activate(cookie);
  assert.equal(signedIn.status, 200, await signedIn.clone().text());
  assert.equal(
    ((await signedIn.json()) as { next: string }).next,
    "/volunteer",
  );
  assert.match(signedIn.headers.get("set-cookie")!, /email_link=.*Max-Age=0/);
  assert.equal((await activate(cookie)).status, 400);
});

test("three wrong codes invalidate both code and link", async () => {
  const proof = await createSignInOTP(
    bindings.DB,
    bindings.BETTER_AUTH_SECRET!,
    "wrong@example.org",
  );
  const wrong = proof.otp === "000000" ? "000001" : "000000";
  for (let attempt = 0; attempt < 3; attempt++)
    assert.equal(
      (await request("/sign-in/email-otp", { ...proof, otp: wrong })).status,
      400,
    );
  assert.equal((await request("/sign-in/email-otp", proof)).status, 403);
  assert.equal((await request("/sign-in/email-otp", proof)).status, 400);
});

test("the plugin stores hashed codes with ten-minute expiry", async () => {
  const now = Date.now();
  const proof = await createSignInOTP(
    bindings.DB,
    bindings.BETTER_AUTH_SECRET!,
    "expiry@example.org",
  );
  const identifier = `sign-in-otp-${proof.email}`;
  const row = await bindings.DB.prepare(
    "SELECT value, expires_at FROM verification WHERE identifier=?",
  )
    .bind(identifier)
    .first<{ value: string; expires_at: number }>();
  assert.ok(row);
  assert.notEqual(row.value.split(":")[0], proof.otp);
  assert.ok(row.expires_at >= now + 600_000);
  assert.ok(row.expires_at <= Date.now() + 600_000);
  await bindings.DB.prepare(
    "UPDATE verification SET expires_at=0 WHERE identifier=?",
  )
    .bind(identifier)
    .run();
  assert.equal((await request("/sign-in/email-otp", proof)).status, 400);
});

test("requesting a new code invalidates the previous code", async () => {
  const old = await createSignInOTP(
    bindings.DB,
    bindings.BETTER_AUTH_SECRET!,
    "rotate@example.org",
  );
  let current = await createSignInOTP(
    bindings.DB,
    bindings.BETTER_AUTH_SECRET!,
    old.email,
  );
  while (current.otp === old.otp)
    current = await createSignInOTP(
      bindings.DB,
      bindings.BETTER_AUTH_SECRET!,
      old.email,
    );
  assert.equal((await request("/sign-in/email-otp", old)).status, 400);
  assert.equal((await request("/sign-in/email-otp", current)).status, 200);
});

test("the per-address verification budget survives code rotation", async () => {
  const email = "verification-quota@example.org";
  for (let attempt = 0; attempt < 10; attempt++) {
    const proof = await createSignInOTP(
      bindings.DB,
      bindings.BETTER_AUTH_SECRET!,
      email,
    );
    const wrong = proof.otp === "000000" ? "000001" : "000000";
    assert.equal(
      (await request("/sign-in/email-otp", { email, otp: wrong })).status,
      400,
    );
  }
  const proof = await createSignInOTP(
    bindings.DB,
    bindings.BETTER_AUTH_SECRET!,
    email,
  );
  assert.equal((await request("/sign-in/email-otp", proof)).status, 429);
});

test("rate limits are atomic, persistent, and do not store raw email/IP keys", async () => {
  const results = await Promise.allSettled(
    Array.from({ length: 12 }, () =>
      takeRateLimit(
        bindings.DB,
        bindings.BETTER_AUTH_SECRET,
        "email:private@example.org",
        3,
        60_000,
      ),
    ),
  );
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    3,
  );
  const rows = await bindings.DB.prepare(
    "SELECT key FROM auth_rate_limit",
  ).all();
  assert.doesNotMatch(JSON.stringify(rows), /private@example.org/);
  const first = await request("/email-otp/send-verification-otp", {
    email: "quota@example.org",
    type: "sign-in",
  });
  assert.equal(first.status, 200);
  assert.equal(
    (
      await request("/email-otp/send-verification-otp", {
        email: "quota@example.org",
        type: "sign-in",
      })
    ).status,
    429,
  );
  assert.equal(outbox.length, 1);
});

test("email hourly limits still apply after the resend cooldown expires", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = new Date("2026-10-16T12:10:00Z").getTime();
  const email = "hourly@example.org";
  for (let i = 0; i <= 10; i++) {
    vi.setSystemTime(start + i * 30_000);
    // Rotate IPs so the separate ten-per-IP budget cannot mask this limit.
    auth = createAuth(bindings, `192.0.2.${i + 1}`, {
      sendEmail: async (email) => {
        outbox.push(email);
      },
    });
    assert.equal(
      (
        await request("/email-otp/send-verification-otp", {
          email,
          type: "sign-in",
        })
      ).status,
      i < 10 ? 200 : 429,
    );
  }
  assert.equal(outbox.length, 10);
  vi.setSystemTime(new Date("2026-10-16T13:00:00Z"));
  assert.equal(
    (
      await request("/email-otp/send-verification-otp", {
        email,
        type: "sign-in",
      })
    ).status,
    200,
  );
  assert.equal(outbox.length, 11);
});

test("sign-in resends enforce the real D1 30-second boundary and replace the old challenge", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = new Date("2026-10-16T12:10:00Z").getTime();
  vi.setSystemTime(start);
  const email = "resend-boundary@example.org";
  const body = { email, type: "sign-in" };
  const cooldownKey = await hashAuthValue(
    bindings.BETTER_AUTH_SECRET,
    `send-cooldown:${email}`,
  );
  const readChallenge = () =>
    bindings.DB.prepare(
      "SELECT id, value, expires_at FROM verification WHERE identifier=? ORDER BY created_at DESC LIMIT 1",
    )
      .bind(`sign-in-otp-${email}`)
      .first<{ id: string; value: string; expires_at: number }>();
  const readCooldown = () =>
    bindings.DB.prepare("SELECT expires_at FROM auth_rate_limit WHERE key=?")
      .bind(cooldownKey)
      .first<{ expires_at: number }>();
  assert.equal(
    (await request("/email-otp/send-verification-otp", body)).status,
    200,
  );
  const original = outbox.at(-1)!;
  const originalChallenge = await readChallenge();
  assert.ok(originalChallenge);
  assert.equal((await readCooldown())?.expires_at, start + 30_000);
  vi.setSystemTime(start + 29_999);
  const tooEarly = await request("/email-otp/send-verification-otp", body);
  assert.equal(tooEarly.status, 429);
  assert.equal(
    ((await tooEarly.json()) as { message: string }).message,
    "Wait 30 seconds before requesting another email.",
  );
  assert.deepEqual(await readChallenge(), originalChallenge);
  assert.equal((await readCooldown())?.expires_at, start + 30_000);
  assert.equal(outbox.length, 1);
  vi.setSystemTime(start + 30_000);
  assert.equal(
    (await request("/email-otp/send-verification-otp", body)).status,
    200,
  );
  const replacement = await readChallenge();
  assert.ok(replacement);
  assert.notEqual(replacement.id, originalChallenge.id);
  assert.equal(replacement.expires_at, start + 30_000 + 600_000);
  assert.equal((await readCooldown())?.expires_at, start + 60_000);
  const latest = outbox.at(-1)!;
  // Better Auth selects only the latest challenge for an identifier.
  // Six-digit codes may randomly repeat, in which case both numeric inputs match.
  if (latest.code !== original.code) {
    assert.notEqual(replacement.value, originalChallenge.value);
    assert.equal(
      (await request("/sign-in/email-otp", { email, otp: original.code }))
        .status,
      400,
    );
  }
  assert.equal(
    (await request("/sign-in/email-otp", { email, otp: latest.code })).status,
    200,
  );
  vi.setSystemTime(start + 60_001);
  assert.equal(
    (await request("/email-otp/send-verification-otp", body)).status,
    200,
  );
  assert.equal(outbox.length, 3);
});

test("the verification budget survives real 30-second resends", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = new Date("2026-10-16T12:10:00Z").getTime();
  const email = "resend-verification-budget@example.org";
  for (let resend = 0; resend < 3; resend++) {
    vi.setSystemTime(start + resend * 30_000);
    assert.equal(
      (
        await request("/email-otp/send-verification-otp", {
          email,
          type: "sign-in",
        })
      ).status,
      200,
    );
    const code = outbox.at(-1)!.code;
    const wrong = code === "000000" ? "000001" : "000000";
    for (let attempt = 0; attempt < 3; attempt++)
      assert.equal(
        (await request("/sign-in/email-otp", { email, otp: wrong })).status,
        400,
      );
  }
  const proof = { email, otp: outbox.at(-1)!.code };
  assert.equal((await request("/sign-in/email-otp", proof)).status, 403);
  assert.equal((await request("/sign-in/email-otp", proof)).status, 429);
  assert.equal(outbox.length, 3);
});

test("email-change requests retain their default 60-second D1 cooldown", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const start = new Date("2026-10-16T12:10:00Z").getTime();
  vi.setSystemTime(start);
  const { cookie } = await signIn();
  const newEmail = "change-cooldown@example.org";
  const body = { newEmail };
  assert.equal(
    (await request("/email-otp/request-email-change", body, cookie)).status,
    200,
  );
  const cooldownKey = await hashAuthValue(
    bindings.BETTER_AUTH_SECRET,
    `send-cooldown:${newEmail}`,
  );
  const row = await bindings.DB.prepare(
    "SELECT expires_at FROM auth_rate_limit WHERE key=?",
  )
    .bind(cooldownKey)
    .first<{ expires_at: number }>();
  assert.equal(row?.expires_at, start + 60_000);
  for (const elapsed of [30_000, 59_999]) {
    vi.setSystemTime(start + elapsed);
    const rejected = await request(
      "/email-otp/request-email-change",
      body,
      cookie,
    );
    assert.equal(rejected.status, 429);
    assert.equal(
      ((await rejected.json()) as { message: string }).message,
      "Wait one minute before requesting another email.",
    );
  }
  vi.setSystemTime(start + 60_000);
  assert.equal(
    (await request("/email-otp/request-email-change", body, cookie)).status,
    200,
  );
  assert.equal(outbox.length, 3);
});

test("email cooldown policy rejects unsupported internal values and client overrides before writes", async () => {
  for (const cooldownMs of [0, -30_000, 1, 30_001, 60_000.5, NaN, Infinity])
    await assert.rejects(
      () =>
        limitEmailRequests(
          bindings.DB,
          bindings.BETTER_AUTH_SECRET,
          "policy@example.org",
          "192.0.2.1",
          cooldownMs,
        ),
      RangeError,
    );
  assert.equal(
    (
      await request("/email-otp/send-verification-otp", {
        email: "policy@example.org",
        type: "sign-in",
        cooldownMs: 0,
      })
    ).status,
    400,
  );
  const counters = await bindings.DB.prepare(
    "SELECT count(*) AS count FROM auth_rate_limit",
  ).first<{ count: number }>();
  assert.equal(counters?.count, 0);
  assert.equal(outbox.length, 0);
});

test("IP sending limits prevent cycling recipient addresses", async () => {
  for (let i = 0; i < 10; i++) {
    assert.equal(
      (
        await request("/email-otp/send-verification-otp", {
          email: `ip-quota-${i}@example.org`,
          type: "sign-in",
        })
      ).status,
      200,
    );
  }
  assert.equal(
    (
      await request("/email-otp/send-verification-otp", {
        email: "one-more@example.org",
        type: "sign-in",
      })
    ).status,
    429,
  );
  assert.equal(outbox.length, 10);
});

test("the global daily limit blocks email requests before creating challenges", async () => {
  await takeEmailBudget(
    bindings.DB,
    bindings.BETTER_AUTH_SECRET,
    emailPolicy.dailyLimit,
  );
  assert.equal(
    (
      await request("/email-otp/send-verification-otp", {
        email: "daily-quota@example.org",
        type: "sign-in",
      })
    ).status,
    429,
  );
  assert.equal(outbox.length, 0);
  const count = await bindings.DB.prepare(
    "SELECT count(*) AS count FROM verification",
  ).first();
  assert.equal(count?.count, 0);
});

test("invalid email requests send no email and create no challenge", async () => {
  for (const email of ["", "not-an-email", "x".repeat(255) + "@example.org"]) {
    assert.equal(
      (
        await request("/email-otp/send-verification-otp", {
          email,
          type: "sign-in",
        })
      ).status,
      400,
    );
  }
  assert.equal(outbox.length, 0);
  const count = await bindings.DB.prepare(
    "SELECT count(*) AS count FROM verification",
  ).first();
  assert.equal(count?.count, 0);
});

test("application requires explicit Code of Conduct acknowledgement before any profile writes", async () => {
  const { cookie } = await signIn();
  const current = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  assert.ok(current);
  for (const input of [
    answers,
    { ...answers, codeOfConductAccepted: false },
    { ...answers, codeOfConductAccepted: "true" },
    { ...answers, codeOfConductAccepted: 1 },
    { ...answers, codeOfConductAccepted: null },
  ]) {
    await assert.rejects(
      () => saveProfile(bindings.DB, current.user.id, input),
      (error: unknown) => error instanceof RequestError && error.status === 400,
    );
  }
  await assert.rejects(
    () => saveProfile(bindings.DB, current.user.id, answers),
    (error: unknown) =>
      error instanceof RequestError && error.message === codeOfConductError,
  );
  for (const table of ["profile", "volunteer_status", "audit_log"]) {
    const count = await bindings.DB.prepare(
      `SELECT count(*) AS n FROM ${table}`,
    ).first();
    assert.equal(count?.n, 0);
  }
  const person = await bindings.DB.prepare("SELECT name FROM user WHERE id=?")
    .bind(current.user.id)
    .first();
  assert.notEqual(person?.name, answers.preferredName);
});

test("application/editing persists all answers, keeps approval, and audits only changed field names", async () => {
  const { cookie } = await signIn();
  const current = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  assert.ok(current);
  const id = current.user.id;
  const started = Date.now();
  await saveProfile(bindings.DB, id, {
    ...answers,
    codeOfConductAccepted: true,
  });
  assert.deepEqual(await loadProfile(bindings.DB, id), answers);
  const initialStatus = await bindings.DB.prepare(
    "SELECT registration_approved FROM volunteer_status WHERE user_id=?",
  )
    .bind(id)
    .first();
  assert.equal(initialStatus?.registration_approved, 0);
  await saveProfile(bindings.DB, id, answers);
  await assert.rejects(
    () =>
      saveProfile(bindings.DB, id, { ...answers, applicationApproved: true }),
    RequestError,
  );
  assert.equal(
    (
      await bindings.DB.prepare(
        "SELECT registration_approved FROM volunteer_status WHERE user_id=?",
      )
        .bind(id)
        .first()
    )?.registration_approved,
    0,
  );
  const acknowledgement = await bindings.DB.prepare(
    "SELECT code_of_conduct_version, code_of_conduct_accepted_at FROM profile WHERE user_id=?",
  )
    .bind(id)
    .first<{
      code_of_conduct_version: string;
      code_of_conduct_accepted_at: number;
    }>();
  assert.equal(acknowledgement?.code_of_conduct_version, codeOfConductVersion);
  assert.ok(
    acknowledgement &&
      acknowledgement.code_of_conduct_accepted_at >= started &&
      acknowledgement.code_of_conduct_accepted_at <= Date.now(),
  );
  await bindings.DB.prepare(
    "INSERT INTO user (id, name, email, email_verified, role, created_at, updated_at) VALUES ('organizer', 'Organizer', 'organizer@example.org', 1, 'organizer', 0, 0)",
  ).run();
  await bindings.DB.prepare(
    "UPDATE volunteer_status SET registration_approved = 1, patrol_approved = 1, approved_by = 'organizer', approved_at = ? WHERE user_id = ?",
  )
    .bind(Date.now(), id)
    .run();
  const edit = {
    ...answers,
    medicalConditions: "Changed sample private answer",
    preferredName: "Updated volunteer",
  };
  await saveProfile(bindings.DB, id, edit);
  assert.deepEqual(await loadProfile(bindings.DB, id), edit);
  assert.deepEqual(
    await bindings.DB.prepare(
      "SELECT code_of_conduct_version, code_of_conduct_accepted_at FROM profile WHERE user_id=?",
    )
      .bind(id)
      .first(),
    acknowledgement,
  );
  const status = await bindings.DB.prepare(
    "SELECT registration_approved, patrol_approved FROM volunteer_status WHERE user_id = ?",
  )
    .bind(id)
    .first();
  assert.equal(status?.patrol_approved, 1);
  assert.equal(status?.registration_approved, 1);
  const logs = await bindings.DB.prepare(
    "SELECT changed_fields FROM audit_log WHERE subject_id = ? ORDER BY created_at",
  )
    .bind(id)
    .all();
  assert.deepEqual(JSON.parse(String(logs.results.at(-1)?.changed_fields)), [
    "preferredName",
    "medicalConditions",
  ]);
  assert.doesNotMatch(
    JSON.stringify(logs),
    /Sample private answer|Changed sample private answer|1993-03-15/,
  );
  const applicationSignIn = await createSignInOTP(
    bindings.DB,
    bindings.BETTER_AUTH_SECRET!,
    "volunteer@example.org",
  );
  const response = await request(
    "/sign-in/email-otp?returnTo=%2Fvolunteer%2Faccount%3Ftab%3Dprofile",
    applicationSignIn,
  );
  assert.equal(((await response.json()) as { next: string }).next, "/events");
});

test("profile edits preserve unsplit legacy names and birthdays without revalidation", async () => {
  const { cookie } = await signIn();
  const current = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  assert.ok(current);
  const id = current.user.id;
  await saveProfile(bindings.DB, id, {
    ...answers,
    codeOfConductAccepted: true,
  });
  await bindings.DB.prepare(
    "UPDATE profile SET first_name=NULL, middle_names='', last_name=NULL, birth_date='2020-01-01' WHERE user_id=?",
  )
    .bind(id)
    .run();
  const { firstName, middleNames, lastName, birthDate, ...editable } = answers;
  await saveProfile(bindings.DB, id, { ...editable, phone: "604-555-0199" });
  assert.deepEqual(
    await bindings.DB.prepare(
      "SELECT first_name, middle_names, last_name, birth_date, preferred_name FROM profile WHERE user_id=?",
    )
      .bind(id)
      .first(),
    {
      first_name: null,
      middle_names: "",
      last_name: null,
      birth_date: "2020-01-01",
      preferred_name: answers.preferredName,
    },
  );
  const submission = await loadSubmittedApplication(bindings.DB, id);
  await saveProfile(bindings.DB, id, {
    ...editable,
    firstName: "Renamed",
    lastName,
    preferredName: "",
  });
  assert.equal((await loadProfile(bindings.DB, id))?.firstName, "Renamed");
  assert.equal((await loadProfile(bindings.DB, id))?.lastName, lastName);
  const session = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  assert.equal(session?.user.name, "Renamed V.");
  assert.deepEqual(await loadSubmittedApplication(bindings.DB, id), submission);
  await saveProfile(bindings.DB, id, {
    ...editable,
    preferredName: "Legacy nickname",
  });
  assert.equal(
    (await loadProfile(bindings.DB, id))?.preferredName,
    "Legacy nickname",
  );
});

test("application-only questions are required once and preserved through profile edits", async () => {
  const { cookie } = await signIn();
  const current = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  assert.ok(current);
  const id = current.user.id;
  const { heardAboutUsSources, motivation, ...editable } = answers;
  for (const input of [
    editable,
    { ...editable, heardAboutUsSources },
    { ...editable, motivation },
  ]) {
    await assert.rejects(
      () =>
        saveProfile(bindings.DB, id, { ...input, codeOfConductAccepted: true }),
      (error: unknown) => error instanceof RequestError && error.status === 400,
    );
  }
  assert.equal(await loadProfile(bindings.DB, id), null);
  await saveProfile(bindings.DB, id, {
    ...answers,
    codeOfConductAccepted: true,
  });
  await saveProfile(bindings.DB, id, {
    ...editable,
    preferredName: "Updated volunteer",
  });
  assert.deepEqual(await loadProfile(bindings.DB, id), {
    ...answers,
    preferredName: "Updated volunteer",
  });
  // A stale client sending the old form cannot replace application-only answers.
  await saveProfile(bindings.DB, id, {
    ...editable,
    preferredName: "Updated again",
    heardAboutUs: "Replacement referral",
    motivation: "Replacement motivation",
  });
  assert.deepEqual(await loadProfile(bindings.DB, id), {
    ...answers,
    preferredName: "Updated again",
  });
  const logs = await bindings.DB.prepare(
    "SELECT changed_fields FROM audit_log WHERE subject_id=?",
  )
    .bind(id)
    .all();
  const edits = logs.results
    .map((row) => JSON.parse(String(row.changed_fields)) as string[])
    .filter((fields) => fields.length === 1);
  assert.deepEqual(edits, [["preferredName"], ["preferredName"]]);
});

test("existing profiles can be edited without inventing Code of Conduct acknowledgement", async () => {
  const { cookie } = await signIn();
  const current = await auth.api.getSession({
    headers: new Headers({ cookie }),
  });
  assert.ok(current);
  const id = current.user.id;
  await saveProfile(bindings.DB, id, {
    ...answers,
    codeOfConductAccepted: true,
  });
  await bindings.DB.prepare(
    "UPDATE profile SET code_of_conduct_version=NULL, code_of_conduct_accepted_at=NULL WHERE user_id=?",
  )
    .bind(id)
    .run();
  await saveProfile(bindings.DB, id, {
    ...answers,
    preferredName: "Existing volunteer",
  });
  assert.deepEqual(
    await bindings.DB.prepare(
      "SELECT code_of_conduct_version, code_of_conduct_accepted_at FROM profile WHERE user_id=?",
    )
      .bind(id)
      .first(),
    { code_of_conduct_version: null, code_of_conduct_accepted_at: null },
  );
});

test("profile validation rejects privilege fields, invalid dates, unknown/duplicate teams and oversized answers", () => {
  for (const input of [
    { ...answers, role: "organizer" },
    { ...answers, patrolApproved: true },
    { ...answers, userId: "another-user" },
    { ...answers, codeOfConductVersion: "forged-version" },
    { ...answers, codeOfConductAcceptedAt: 0 },
    { ...answers, birthDate: "1995-02-31" },
    { ...answers, birthDate: "2999-01-01" },
    { ...answers, teams: ["unknown"] },
    { ...answers, teams: ["outreach", "outreach"] },
    { ...answers, medicalConditions: "x".repeat(2001) },
  ])
    assert.equal(profileSchema.safeParse(input).success, false);
});

test("one highest certification is required for Medic and training details only for Other", () => {
  assert.equal(profileSchema.safeParse(answers).success, true);
  for (const teams of [
    ["outreach"],
    ["outreach", "medic"],
    ["outreach", "non-patrol"],
  ]) {
    for (const certifications of [[], ["advanced-first-aid"], ["other"]]) {
      for (const experience of [undefined, "", " ", " \t\n\u00a0 "]) {
        assert.equal(
          profileSchema.safeParse({
            ...answers,
            teams,
            certifications,
            experience,
            certificationExpiry: "2030-10-14",
          }).success,
          !teams.includes("medic") ||
            (certifications.length > 0 && !certifications.includes("other")),
        );
      }
    }
  }
  for (const certifications of [
    undefined,
    [],
    ["unknown"],
    ["nurse-practitioner-physician", "nurse-practitioner-physician"],
    ["advanced-first-aid", "nurse"],
    "physician",
    null,
  ]) {
    assert.equal(
      profileSchema.safeParse({
        ...answers,
        teams: ["outreach", "medic"],
        certifications,
        certificationExpiry: "2030-10-14",
      }).success,
      false,
    );
  }
  for (const option of certificationOptions) {
    assert.equal(
      profileSchema.safeParse({
        ...answers,
        teams: ["outreach", "medic"],
        certifications: [option.value],
        certificationExpiry: "2030-10-14",
      }).success,
      true,
    );
  }
});

test("relevant training requires an answer for every team, exclusive None, and conditional details", () => {
  for (const teams of [
    ["outreach"],
    ["outreach", "medic"],
    ["outreach", "non-patrol"],
  ]) {
    for (const training of [
      [],
      ["none"],
      ["naloxone-administration", "basic-first-aid-cpr"],
      ["other"],
    ]) {
      for (const otherTraining of [
        undefined,
        "",
        " \t\n\u00a0 ",
        "Crisis intervention course",
      ]) {
        assert.equal(
          profileSchema.safeParse({
            ...answers,
            teams,
            certifications: ["advanced-first-aid"],
            certificationExpiry: "2030-10-14",
            training,
            otherTraining,
          }).success,
          training.length > 0 &&
            (!training.includes("other") || Boolean(otherTraining?.trim())),
        );
      }
    }
  }
  for (const training of [
    undefined,
    null,
    "naloxone-trainer",
    ["unknown"],
    ["naloxone-trainer", "naloxone-trainer"],
    ["none", "naloxone-trainer"],
    ["none", "other"],
  ])
    assert.equal(
      profileSchema.safeParse({ ...answers, training }).success,
      false,
    );
  assert.equal(
    profileSchema.safeParse({ ...answers, otherTraining: "x".repeat(2049) })
      .success,
    false,
  );
  assert.equal(trainingOptions.at(-1)?.value, "none");
  const all = trainingOptions
    .filter((option) => option.value !== "none")
    .map((option) => option.value);
  assert.deepEqual(
    profileSchema.parse({
      ...answers,
      training: [...all].reverse(),
      otherTraining: "Details",
      expiredFirstAidDetails: "Expired OFA Level 2",
      crisisInterventionDetails: "Crisis prevention course",
    }).training,
    all,
  );
});

test("relevant training and Other details round-trip independently of medical certifications and appear in organizer views", async () => {
  const { cookie } = await signIn();
  const current = (await auth.api.getSession({
    headers: new Headers({ cookie }),
  }))!;
  const id = current.user.id;
  const training = ["naloxone-administration", "crisis-intervention", "other"];
  const otherTraining = "Crisis intervention course";
  const crisisInterventionDetails = "Crisis prevention certification";
  const relevantExperience = ["overdose-response", "other"];
  const otherExperience = "Community pantry volunteer";
  await saveProfile(bindings.DB, id, {
    ...answers,
    training: [...training].reverse(),
    otherTraining: ` ${otherTraining} `,
    crisisInterventionDetails: ` ${crisisInterventionDetails} `,
    relevantExperience: [...relevantExperience].reverse(),
    otherExperience: ` ${otherExperience} `,
    codeOfConductAccepted: true,
  });
  const expected = {
    ...answers,
    training,
    otherTraining,
    crisisInterventionDetails,
    relevantExperience,
    otherExperience,
  };
  assert.deepEqual(await loadProfile(bindings.DB, id), expected);
  await bindings.DB.prepare("UPDATE user SET role='organizer' WHERE id=?")
    .bind(id)
    .run();
  const { actor } = await accountContext(
    bindings,
    new Request(origin, { headers: { cookie } }),
  );
  assert.ok(actor);
  assert.deepEqual(
    (await viewVolunteerProfile(bindings.DB, actor, id))?.answers,
    expected,
  );
  await assert.rejects(
    () => saveProfile(bindings.DB, id, { ...expected, otherTraining: " " }),
    RequestError,
  );
  assert.deepEqual(await loadProfile(bindings.DB, id), expected);
  const { otherTraining: _, ...hiddenDetails } = expected;
  await saveProfile(bindings.DB, id, {
    ...hiddenDetails,
    training: ["naloxone-administration"],
    crisisInterventionDetails: "",
  });
  assert.deepEqual(await loadProfile(bindings.DB, id), {
    ...expected,
    training: ["naloxone-administration"],
    crisisInterventionDetails: "",
  });
  await assert.rejects(
    saveProfile(bindings.DB, id, { ...expected, training: [] }),
    RequestError,
  );
  // A previously optional, unanswered profile stays editable without guessing None.
  await bindings.DB.prepare(
    "UPDATE profile SET relevant_training='[]' WHERE user_id=?",
  )
    .bind(id)
    .run();
  const { training: _training, otherTraining: _other, ...legacyEdit } = answers;
  await saveProfile(bindings.DB, id, {
    ...legacyEdit,
    preferredName: "Legacy edit",
  });
  assert.deepEqual((await loadProfile(bindings.DB, id))?.training, []);
  // Loading and unrelated edits must not manufacture Outreach for legacy profiles.
  await bindings.DB.prepare(
    "UPDATE profile SET teams='[\"non-patrol\"]' WHERE user_id=?",
  )
    .bind(id)
    .run();
  assert.deepEqual((await loadProfile(bindings.DB, id))?.teams, ["non-patrol"]);
  const { teams: _teams, ...withoutTeams } = legacyEdit;
  await saveProfile(bindings.DB, id, {
    ...withoutTeams,
    preferredName: "Legacy team edit",
  });
  assert.deepEqual((await loadProfile(bindings.DB, id))?.teams, ["non-patrol"]);
  assert.deepEqual(
    (await viewVolunteerProfile(bindings.DB, actor, id))?.answers.teams,
    ["non-patrol"],
  );
});

test("dedicated training details round-trip, clear when unchecked, and preserve legacy submissions and edits", async () => {
  const { cookie } = await signIn();
  const current = (await auth.api.getSession({
    headers: new Headers({ cookie }),
  }))!;
  const id = current.user.id;
  await saveProfile(bindings.DB, id, {
    ...answers,
    training: ["expired-first-aid", "crisis-intervention", "other"],
    expiredFirstAidDetails: " Expired OFA Level 2 ",
    crisisInterventionDetails: " Crisis prevention course ",
    otherTraining: "Original Other text",
    codeOfConductAccepted: true,
  });
  const original = (await loadProfile(bindings.DB, id))!;
  assert.equal(original.expiredFirstAidDetails, "Expired OFA Level 2");
  assert.equal(original.crisisInterventionDetails, "Crisis prevention course");
  const submission = await loadSubmittedApplication(bindings.DB, id);
  assert.equal(
    submission?.answers.expiredFirstAidDetails,
    original.expiredFirstAidDetails,
  );
  await assert.rejects(
    saveProfile(bindings.DB, id, {
      ...original,
      crisisInterventionDetails: " ",
    }),
    RequestError,
  );
  await saveProfile(bindings.DB, id, {
    ...original,
    training: ["other"],
    expiredFirstAidDetails: "x".repeat(2001),
  });
  const cleared = (await loadProfile(bindings.DB, id))!;
  assert.equal(cleared.expiredFirstAidDetails, "");
  assert.equal(cleared.crisisInterventionDetails, "");
  assert.equal(cleared.otherTraining, "Original Other text");
  assert.deepEqual(await loadSubmittedApplication(bindings.DB, id), submission);
  await bindings.DB.prepare(
    'UPDATE profile SET relevant_training=\'["expired-first-aid","crisis-intervention","other"]\' WHERE user_id=?',
  )
    .bind(id)
    .run();
  const legacy = (await loadProfile(bindings.DB, id))!;
  const {
    expiredFirstAidDetails: _expired,
    crisisInterventionDetails: _crisis,
    ...oldBaseline
  } = legacy;
  await writeProfile(
    bindings.DB,
    id,
    { ...oldBaseline, preferredName: "Legacy edit" },
    { intent: "edit", baseline: oldBaseline as typeof legacy },
  );
  assert.equal(
    (await loadProfile(bindings.DB, id))?.otherTraining,
    "Original Other text",
  );
  assert.deepEqual(await loadSubmittedApplication(bindings.DB, id), submission);
});

test("legacy combined training round-trips through an unrelated profile edit without changing the submission", async () => {
  const { cookie } = await signIn();
  const current = (await auth.api.getSession({
    headers: new Headers({ cookie }),
  }))!;
  const id = current.user.id;
  await saveProfile(bindings.DB, id, {
    ...answers,
    codeOfConductAccepted: true,
  });
  const submission = await loadSubmittedApplication(bindings.DB, id);
  await bindings.DB.prepare(
    "UPDATE profile SET relevant_training=?, other_training=?, relevant_experience=NULL WHERE user_id=?",
  )
    .bind(
      JSON.stringify(["naloxone-trainer", "overdose-response", "other"]),
      "Original Other answer",
      id,
    )
    .run();
  const legacy = (await loadProfile(bindings.DB, id))!;
  assert.deepEqual(legacy.training, ["other"]);
  assert.equal(
    legacy.otherTraining,
    "Original Other answer\nCertified naloxone trainer",
  );
  assert.deepEqual(legacy.relevantExperience, ["overdose-response"]);
  await saveProfile(bindings.DB, id, {
    ...legacy,
    preferredName: "Updated display name",
  });
  assert.deepEqual(await loadProfile(bindings.DB, id), {
    ...legacy,
    preferredName: "Updated display name",
  });
  assert.deepEqual(await loadSubmittedApplication(bindings.DB, id), submission);
  // A legacy one-sided positive answer does not become an invented negative answer.
  await bindings.DB.prepare(
    "UPDATE profile SET relevant_training='[\"overdose-response\"]', other_training='', relevant_experience=NULL WHERE user_id=?",
  )
    .bind(id)
    .run();
  const oneSided = (await loadProfile(bindings.DB, id))!;
  assert.deepEqual(oneSided.training, []);
  assert.deepEqual(oneSided.relevantExperience, ["overdose-response"]);
  await saveProfile(bindings.DB, id, { ...oneSided, pronouns: "they/them" });
  assert.deepEqual((await loadProfile(bindings.DB, id))?.training, []);
});

test("Other requires a description and accepts only blank or valid expiry dates", () => {
  const other = {
    ...answers,
    teams: ["outreach", "medic"],
    certifications: ["other"],
    experience: "Community first aid",
  };
  for (const certificationExpiry of [undefined, "", "2029-04-12"])
    assert.ok(
      profileSchema.safeParse({ ...other, certificationExpiry }).success,
    );
  assert.equal(
    profileSchema.safeParse({ ...other, experience: "  " }).success,
    false,
  );
  assert.equal(
    profileSchema.safeParse({ ...other, certificationExpiry: "2029-02-30" })
      .success,
    false,
  );
  for (const { value } of certificationOptions)
    assert.equal(
      profileSchema.safeParse({
        ...other,
        certifications: [value],
        certificationExpiry: "",
      }).success,
      value === "other",
    );
});

test("named certifications require an expiry date for Medic", () => {
  for (const teams of [
    ["outreach"],
    ["outreach", "medic"],
    ["outreach", "non-patrol"],
  ]) {
    for (const certificationExpiry of [
      undefined,
      "",
      " \t\n\u00a0 ",
      "2030-10-14",
      "2020-01-01",
    ]) {
      const parsed = profileSchema.safeParse({
        ...answers,
        teams,
        certifications: ["advanced-first-aid"],
        certificationExpiry,
      });
      assert.equal(
        parsed.success,
        !teams.includes("medic") || Boolean(certificationExpiry?.trim()),
      );
      if (!parsed.success)
        assert.deepEqual(
          parsed.error.issues.map((issue) => issue.path),
          [["certificationExpiry"]],
        );
    }
  }
});

test("highest certification and expiry round-trip, preserve legacy answers and appear in organizer views", async () => {
  const { cookie } = await signIn();
  const current = (await auth.api.getSession({
    headers: new Headers({ cookie }),
  }))!;
  const id = current.user.id;
  const { certification: _, ...editable } = answers;
  const legacy = "Previously recorded medical training";
  await saveProfile(bindings.DB, id, {
    ...answers,
    certification: legacy,
    codeOfConductAccepted: true,
  });
  const certifications = ["nurse-practitioner-physician"];
  const certificationExpiry = "2030-10-14";
  await saveProfile(bindings.DB, id, {
    ...editable,
    teams: ["outreach", "medic"],
    certifications,
    certificationExpiry,
  });
  const expected = {
    ...answers,
    certification: legacy,
    teams: ["outreach", "medic"],
    certifications,
    certificationExpiry,
  };
  assert.deepEqual(await loadProfile(bindings.DB, id), expected);
  const {
    certifications: __,
    certificationExpiry: ___,
    ...olderClient
  } = editable;
  await saveProfile(bindings.DB, id, {
    ...olderClient,
    teams: ["outreach", "medic"],
  });
  assert.deepEqual(await loadProfile(bindings.DB, id), expected);
  await bindings.DB.prepare("UPDATE user SET role='organizer' WHERE id=?")
    .bind(id)
    .run();
  const { actor: organizer } = await accountContext(
    bindings,
    new Request(origin, { headers: { cookie } }),
  );
  assert.ok(organizer);
  // Existing separate credentials still display under their combined options.
  await bindings.DB.prepare(
    "UPDATE profile SET medical_certifications=? WHERE user_id=?",
  )
    .bind(
      JSON.stringify([
        "respiratory-therapist",
        "nurse-practitioner",
        "physician",
      ]),
      id,
    )
    .run();
  assert.deepEqual(await loadProfile(bindings.DB, id), expected);
  assert.deepEqual(
    (await viewVolunteerProfile(bindings.DB, organizer, id))?.answers,
    expected,
  );
  // Do not invent a highest credential or discard old multiselect answers.
  await bindings.DB.prepare(
    "UPDATE profile SET medical_certifications=? WHERE user_id=?",
  )
    .bind(
      JSON.stringify(["advanced-first-aid", "paramedic", "registered-nurse"]),
      id,
    )
    .run();
  assert.deepEqual((await loadProfile(bindings.DB, id))?.certifications, [
    "advanced-first-aid",
    "paramedic",
    "nurse",
  ]);
  await assert.rejects(
    () =>
      saveProfile(bindings.DB, id, {
        ...olderClient,
        teams: ["outreach", "medic"],
      }),
    RequestError,
  );
  await saveProfile(bindings.DB, id, {
    ...olderClient,
    teams: ["outreach", "medic"],
    certifications: ["nurse"],
  });
  assert.deepEqual((await loadProfile(bindings.DB, id))?.certifications, [
    "nurse",
  ]);
  assert.equal(
    (await loadProfile(bindings.DB, id))?.certificationExpiry,
    certificationExpiry,
  );
});

test("sign-out revokes the session rather than just removing the browser cookie", async () => {
  const { cookie } = await signIn();
  assert.equal((await request("/sign-out", {}, cookie)).status, 200);
  assert.equal(
    await auth.api.getSession({ headers: new Headers({ cookie }) }),
    null,
  );
});

test("email changes verify the new address and keep the same account, profile and approval", async () => {
  const { cookie } = await signIn();
  const current = (await auth.api.getSession({
    headers: new Headers({ cookie }),
  }))!;
  await saveProfile(bindings.DB, current.user.id, {
    ...answers,
    codeOfConductAccepted: true,
  });
  await bindings.DB.prepare("UPDATE user SET role='organizer' WHERE id=?")
    .bind(current.user.id)
    .run();
  await bindings.DB.prepare(
    "UPDATE volunteer_status SET patrol_approved=1, approved_by=?, approved_at=? WHERE user_id=?",
  )
    .bind(current.user.id, Date.now(), current.user.id)
    .run();
  const sent = await request(
    "/email-otp/request-email-change",
    { newEmail: " New@Example.org " },
    cookie,
  );
  assert.equal(sent.status, 200, await sent.clone().text());
  const challenge = outbox.at(-1)!;
  assert.equal(challenge.purpose, "change-email");
  assert.equal(challenge.email, "new@example.org");
  assert.equal(challenge.url, `${origin}/volunteer/account`);
  assert.equal(
    (await auth.api.getSession({ headers: new Headers({ cookie }) }))?.user
      .email,
    current.user.email,
  );
  const row = await bindings.DB.prepare(
    "SELECT value, expires_at FROM verification WHERE identifier=?",
  )
    .bind("change-email-otp-volunteer@example.org-new@example.org")
    .first<{ value: string; expires_at: number }>();
  assert.ok(row);
  assert.notEqual(row.value.split(":")[0], challenge.code);
  assert.ok(row.expires_at > Date.now() + 590_000);
  const confirmed = await request(
    "/email-otp/change-email",
    { newEmail: "New@Example.org", otp: challenge.code },
    cookie,
  );
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const updated = (await auth.api.getSession({
    headers: new Headers({ cookie }),
  }))!;
  assert.equal(updated.user.id, current.user.id);
  assert.equal(updated.user.email, "new@example.org");
  assert.equal(updated.user.emailVerified, true);
  assert.equal(updated.user.role, "organizer");
  assert.deepEqual(await loadProfile(bindings.DB, current.user.id), answers);
  assert.equal(
    (
      await bindings.DB.prepare(
        "SELECT patrol_approved FROM volunteer_status WHERE user_id=?",
      )
        .bind(current.user.id)
        .first()
    )?.patrol_approved,
    1,
  );
  assert.equal(
    (
      await request(
        "/email-otp/change-email",
        { newEmail: "new@example.org", otp: challenge.code },
        cookie,
      )
    ).status,
    400,
  );
  const nextSignIn = await request(
    "/sign-in/email-otp",
    await createSignInOTP(
      bindings.DB,
      bindings.BETTER_AUTH_SECRET,
      "new@example.org",
    ),
  );
  assert.equal(nextSignIn.status, 200, await nextSignIn.clone().text());
  assert.equal(
    (
      await auth.api.getSession({
        headers: new Headers({ cookie: cookies(nextSignIn) }),
      })
    )?.user.id,
    current.user.id,
  );
  assert.equal(
    (await bindings.DB.prepare("SELECT count(*) AS n FROM user").first())?.n,
    1,
  );
});

test("a confirmed email change tells the old address once, without naming the new one", async () => {
  const { cookie } = await signIn();
  const newEmail = "new@example.org";
  await request("/email-otp/request-email-change", { newEmail }, cookie);
  const { code } = outbox.at(-1)!;
  const { messages } = bindings.EMAIL as ReturnType<typeof emailSender>;
  const wrong = code === "000000" ? "000001" : "000000";
  await request("/email-otp/change-email", { newEmail, otp: wrong }, cookie);
  assert.equal(messages.length, 0);
  const responses = await Promise.all([
    request("/email-otp/change-email", { newEmail, otp: code }, cookie),
    request("/email-otp/change-email", { newEmail, otp: code }, cookie),
  ]);
  assert.equal(responses.filter((response) => response.ok).length, 1);
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].to, ["volunteer@example.org"]);
  assert.equal(messages[0].subject, "Your account email was changed");
  assert.match(
    String(messages[0].text),
    /If you didn't change it, contact an organizer/,
  );
  for (const content of [messages[0].text, messages[0].html])
    assert.doesNotMatch(String(content), /new@example\.org|href=/);
});

test("an email change survives a failed notice, and the notice ignores a spent budget", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const { cookie } = await signIn();
  const newEmail = "new@example.org";
  await request("/email-otp/request-email-change", { newEmail }, cookie);
  await bindings.DB.prepare("UPDATE auth_rate_limit SET count=? WHERE key=?")
    .bind(
      emailPolicy.dailyLimit,
      (await emailBudgetKeys(bindings.BETTER_AUTH_SECRET, Date.now())).key,
    )
    .run();
  const sender = emailSender(() => {
    throw emailError("E_INTERNAL_SERVER_ERROR");
  });
  bindings.EMAIL = sender;
  const response = await request(
    "/email-otp/change-email",
    { newEmail, otp: outbox.at(-1)!.code },
    cookie,
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true });
  assert.equal(sender.send.mock.calls.length, 1);
  assert.deepEqual(log.mock.calls, [
    ['{"event":"email_change_notice","outcome":"unconfirmed"}'],
  ]);
  log.mockRestore();
  assert.equal(
    (await auth.api.getSession({ headers: new Headers({ cookie }) }))?.user
      .email,
    newEmail,
  );
});

test("local email changes send no notice", async () => {
  const sender = emailSender();
  await sendEmailChangedNotice(sender, "old@example.org", "local");
  assert.equal(sender.send.mock.calls.length, 0);
});

test("email changes require a fresh verified session and validate inputs before sending", async () => {
  for (const path of [
    "/email-otp/request-email-change",
    "/email-otp/change-email",
  ])
    assert.equal(
      (
        await request(path, {
          newEmail: "new@example.org",
          ...(path.endsWith("/change-email") && { otp: "123456" }),
        })
      ).status,
      401,
    );
  const { cookie } = await signIn();
  const current = (await auth.api.getSession({
    headers: new Headers({ cookie }),
  }))!;
  for (const body of [
    { newEmail: "not-an-email" },
    { newEmail: "x".repeat(255) + "@example.org" },
    { newEmail: "Volunteer@Example.org" },
    { newEmail: "new@example.org", userId: "someone-else" },
  ])
    assert.equal(
      (await request("/email-otp/request-email-change", body, cookie)).status,
      400,
    );
  await bindings.DB.prepare("UPDATE session SET created_at=? WHERE id=?")
    .bind(Date.now() - 2 * 86_400_000, current.session.id)
    .run();
  for (const path of [
    "/email-otp/request-email-change",
    "/email-otp/change-email",
  ])
    assert.equal(
      (
        await request(
          path,
          {
            newEmail: "new@example.org",
            ...(path.endsWith("/change-email") && { otp: "123456" }),
          },
          cookie,
        )
      ).status,
      403,
    );
  assert.equal(outbox.length, 1);
  assert.equal(
    (
      await bindings.DB.prepare(
        "SELECT count(*) AS n FROM verification WHERE identifier LIKE 'change-email-otp-%'",
      ).first()
    )?.n,
    0,
  );
});

test("email-change codes cannot sign in, change another account or change a different address", async () => {
  const { cookie } = await signIn();
  const other = await signIn("other@example.org");
  assert.equal(
    (
      await request(
        "/email-otp/request-email-change",
        { newEmail: "new@example.org" },
        cookie,
      )
    ).status,
    200,
  );
  const code = outbox.at(-1)!.code;
  assert.equal(
    (
      await request("/sign-in/email-otp", {
        email: "new@example.org",
        otp: code,
      })
    ).status,
    400,
  );
  assert.equal(
    (
      await request(
        "/email-otp/change-email",
        { newEmail: "new@example.org", otp: code },
        other.cookie,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await request(
        "/email-otp/change-email",
        { newEmail: "different@example.org", otp: code },
        cookie,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await request(
        "/email-otp/change-email",
        { newEmail: "new@example.org", otp: code },
        cookie,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await auth.api.getSession({
        headers: new Headers({ cookie: other.cookie }),
      })
    )?.user.email,
    "other@example.org",
  );
});

test("email-change codes expire, limit wrong attempts, and resending replaces the code", async () => {
  const { cookie } = await signIn();
  const newEmail = "new@example.org";
  assert.equal(
    (await request("/email-otp/request-email-change", { newEmail }, cookie))
      .status,
    200,
  );
  const original = outbox.at(-1)!.code;
  const wrong = original === "000000" ? "000001" : "000000";
  for (let i = 0; i < 3; i++)
    assert.equal(
      (
        await request(
          "/email-otp/change-email",
          { newEmail, otp: wrong },
          cookie,
        )
      ).status,
      400,
    );
  assert.equal(
    (
      await request(
        "/email-otp/change-email",
        { newEmail, otp: original },
        cookie,
      )
    ).status,
    403,
  );
  const cooldown = await hashAuthValue(
    bindings.BETTER_AUTH_SECRET,
    `send-cooldown:${newEmail}`,
  );
  await bindings.DB.prepare(
    "UPDATE auth_rate_limit SET expires_at=0 WHERE key=?",
  )
    .bind(cooldown)
    .run();
  assert.equal(
    (await request("/email-otp/request-email-change", { newEmail }, cookie))
      .status,
    200,
  );
  const expired = outbox.at(-1)!.code;
  await bindings.DB.prepare(
    "UPDATE verification SET expires_at=0 WHERE identifier=?",
  )
    .bind(`change-email-otp-volunteer@example.org-${newEmail}`)
    .run();
  assert.equal(
    (
      await request(
        "/email-otp/change-email",
        { newEmail, otp: expired },
        cookie,
      )
    ).status,
    400,
  );
  await bindings.DB.prepare(
    "UPDATE auth_rate_limit SET expires_at=0 WHERE key=?",
  )
    .bind(cooldown)
    .run();
  assert.equal(
    (await request("/email-otp/request-email-change", { newEmail }, cookie))
      .status,
    200,
  );
  const latest = outbox.at(-1)!.code;
  if (latest !== original)
    assert.equal(
      (
        await request(
          "/email-otp/change-email",
          { newEmail, otp: original },
          cookie,
        )
      ).status,
      400,
    );
  assert.equal(
    (
      await request(
        "/email-otp/change-email",
        { newEmail, otp: latest },
        cookie,
      )
    ).status,
    200,
  );
});

test("email-change requests share email budgets and never expose codes in hosted responses", async () => {
  const { cookie } = await signIn();
  auth = createAuth(bindings, "192.0.2.1", {
    sendEmail: async (email) => {
      outbox.push(email);
      return email;
    },
  });
  const body = { newEmail: "new@example.org" };
  const sent = await request("/email-otp/request-email-change", body, cookie);
  assert.equal(sent.status, 200);
  assert.deepEqual(await sent.json(), { success: true });
  assert.equal(
    (await request("/email-otp/request-email-change", body, cookie)).status,
    429,
  );
  assert.equal(
    (
      await request("/email-otp/send-verification-otp", {
        email: body.newEmail,
        type: "sign-in",
      })
    ).status,
    429,
  );
  assert.equal(outbox.length, 2);
});

test("resending an email-change code invalidates the previous one and concurrent confirmation succeeds once", async () => {
  const { cookie } = await signIn();
  const newEmail = "new@example.org";
  await request("/email-otp/request-email-change", { newEmail }, cookie);
  const original = outbox.at(-1)!.code;
  const cooldown = await hashAuthValue(
    bindings.BETTER_AUTH_SECRET,
    `send-cooldown:${newEmail}`,
  );
  await bindings.DB.prepare(
    "UPDATE auth_rate_limit SET expires_at=0 WHERE key=?",
  )
    .bind(cooldown)
    .run();
  await request("/email-otp/request-email-change", { newEmail }, cookie);
  const latest = outbox.at(-1)!.code;
  if (latest !== original)
    assert.equal(
      (
        await request(
          "/email-otp/change-email",
          { newEmail, otp: original },
          cookie,
        )
      ).status,
      400,
    );
  const responses = await Promise.all([
    request("/email-otp/change-email", { newEmail, otp: latest }, cookie),
    request("/email-otp/change-email", { newEmail, otp: latest }, cookie),
  ]);
  assert.equal(responses.filter((response) => response.ok).length, 1);
});

test("existing addresses cannot be taken over and failed delivery leaves no usable email-change code", async () => {
  const { cookie } = await signIn();
  const other = await signIn("taken@example.org");
  const cooldown = await hashAuthValue(
    bindings.BETTER_AUTH_SECRET,
    "send-cooldown:taken@example.org",
  );
  await bindings.DB.prepare(
    "UPDATE auth_rate_limit SET expires_at=0 WHERE key=?",
  )
    .bind(cooldown)
    .run();
  const taken = await request(
    "/email-otp/request-email-change",
    { newEmail: "Taken@Example.org" },
    cookie,
  );
  assert.equal(taken.status, 200);
  assert.deepEqual(await taken.json(), { success: true });
  assert.equal(outbox.length, 2);
  assert.equal(
    (
      await request(
        "/email-otp/change-email",
        { newEmail: "taken@example.org", otp: "123456" },
        cookie,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await auth.api.getSession({
        headers: new Headers({ cookie: other.cookie }),
      })
    )?.user.email,
    "taken@example.org",
  );
  auth = createAuth(bindings, "192.0.2.1", {
    sendEmail: async (email) => {
      outbox.push(email);
      throw new Error("private delivery details");
    },
  });
  const failure = await request(
    "/email-otp/request-email-change",
    { newEmail: "failure@example.org" },
    cookie,
  );
  assert.equal(failure.status, 503);
  assert.doesNotMatch(
    await failure.text(),
    /private delivery details|localEmail/,
  );
  assert.equal(
    (
      await bindings.DB.prepare(
        "SELECT count(*) AS n FROM verification WHERE identifier LIKE 'change-email-otp-%'",
      ).first()
    )?.n,
    0,
  );
  assert.equal(
    (
      await request(
        "/email-otp/change-email",
        { newEmail: "failure@example.org", otp: outbox.at(-1)!.code },
        cookie,
      )
    ).status,
    400,
  );
  assert.equal(
    (await auth.api.getSession({ headers: new Headers({ cookie }) }))?.user
      .email,
    "volunteer@example.org",
  );
});

test.each(["organizer", "volunteer"])(
  "%s with event access lands on /events after TOTP or a backup code",
  async (role) => {
    const signedIn = await signIn();
    const initial = await auth.api.getSession({
      headers: new Headers({ cookie: signedIn.cookie }),
    });
    const userId = initial!.user.id;
    await saveProfile(bindings.DB, userId, {
      ...answers,
      codeOfConductAccepted: true,
    });
    await bindings.DB.prepare("UPDATE user SET role=? WHERE id=?")
      .bind(role, userId)
      .run();
    await bindings.DB.prepare(
      "UPDATE volunteer_status SET registration_approved=1 WHERE user_id=?",
    )
      .bind(userId)
      .run();
    if (role === "volunteer")
      await bindings.DB.prepare(
        "UPDATE profile SET naloxone_completed_at=? WHERE user_id=?",
      )
        .bind(Date.now(), userId)
        .run();
    const enabled = await request(
      "/two-factor/enable",
      { method: "totp" },
      signedIn.cookie,
    );
    assert.equal(enabled.status, 200, await enabled.clone().text());
    const setup = (await enabled.json()) as {
      totpURI: string;
      backupCodes: string[];
    };
    const secret = new URL(setup.totpURI).searchParams.get("secret")!;
    const confirmed = await request(
      "/two-factor/verify-totp",
      { code: totpFromSetupKey(secret) },
      signedIn.cookie,
    );
    assert.equal(confirmed.status, 200, await confirmed.clone().text());
    await request("/sign-out", {}, cookies(confirmed));
    for (const method of ["totp", "backup-code"]) {
      const proof = await createSignInOTP(
        bindings.DB,
        bindings.BETTER_AUTH_SECRET!,
        "volunteer@example.org",
      );
      const pending = await request("/sign-in/email-otp", proof);
      assert.equal(pending.status, 200, await pending.clone().text());
      const challenge = (await pending.json()) as {
        twoFactorRedirect: boolean;
        next?: string;
      };
      assert.equal(challenge.twoFactorRedirect, true);
      assert.equal(challenge.next, undefined);
      const verified = await request(
        `/two-factor/verify-${method}`,
        {
          code:
            method === "totp" ? totpFromSetupKey(secret) : setup.backupCodes[0],
        },
        cookies(pending),
      );
      assert.equal(verified.status, 200, await verified.clone().text());
      assert.equal(
        ((await verified.json()) as { next: string }).next,
        "/events",
      );
      await request("/sign-out", {}, cookies(verified));
    }
  },
);

test("passwordless two-factor enrollment and login cannot bypass the authenticator", async () => {
  const signedIn = await signIn();
  const initial = await auth.api.getSession({
    headers: new Headers({ cookie: signedIn.cookie }),
  });
  await saveProfile(bindings.DB, initial!.user.id, {
    ...answers,
    codeOfConductAccepted: true,
  });
  const enabled = await request(
    "/two-factor/enable",
    { method: "totp" },
    signedIn.cookie,
  );
  assert.equal(enabled.status, 200, await enabled.clone().text());
  const setup = (await enabled.json()) as {
    totpURI: string;
    backupCodes: string[];
  };
  assert.equal(setup.backupCodes.length, 10);
  const secret = new URL(setup.totpURI).searchParams.get("secret")!;
  const code = totpFromSetupKey(secret);
  const confirmed = await request(
    "/two-factor/verify-totp",
    { code },
    signedIn.cookie,
  );
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const currentCookie = cookies(confirmed) || signedIn.cookie;
  const current = await auth.api.getSession({
    headers: new Headers({ cookie: currentCookie }),
  });
  assert.equal(current?.user.twoFactorEnabled, true);
  assert.equal(current?.session.twoFactorVerified, true);
  assert.equal(
    (
      await request(
        "/email-otp/request-email-change",
        { newEmail: "factor-new@example.org" },
        currentCookie,
      )
    ).status,
    200,
  );
  const emailChange = outbox.at(-1)!;
  await bindings.DB.prepare(
    "UPDATE session SET two_factor_verified=0 WHERE id=?",
  )
    .bind(current!.session.id)
    .run();
  assert.equal(
    (
      await request(
        "/email-otp/change-email",
        { newEmail: emailChange.email, otp: emailChange.code },
        currentCookie,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await request(
        "/email-otp/request-email-change",
        { newEmail: "factor-other@example.org" },
        currentCookie,
      )
    ).status,
    403,
  );
  await bindings.DB.prepare(
    "UPDATE session SET two_factor_verified=1 WHERE id=?",
  )
    .bind(current!.session.id)
    .run();
  assert.equal(
    (
      await request(
        "/email-otp/change-email",
        { newEmail: emailChange.email, otp: emailChange.code },
        currentCookie,
      )
    ).status,
    200,
  );
  assert.equal(
    (
      await auth.api.getSession({
        headers: new Headers({ cookie: currentCookie }),
      })
    )?.user.twoFactorEnabled,
    true,
  );
  await request("/sign-out", {}, currentCookie);
  const proof = await createSignInOTP(
    bindings.DB,
    bindings.BETTER_AUTH_SECRET!,
    "factor-new@example.org",
  );
  const pending = await request(
    "/sign-in/email-otp?returnTo=%2Fvolunteer%2Faccount%3Ftab%3Dsample",
    proof,
  );
  assert.equal(
    ((await pending.json()) as { twoFactorRedirect: boolean })
      .twoFactorRedirect,
    true,
  );
  const pendingCookie = cookies(pending);
  assert.equal(
    await auth.api.getSession({
      headers: new Headers({ cookie: pendingCookie }),
    }),
    null,
  );
  const wrong = await request(
    "/two-factor/verify-totp",
    { code: "wrong" },
    pendingCookie,
  );
  assert.equal(wrong.status, 401);
  assert.equal(
    await auth.api.getSession({
      headers: new Headers({ cookie: pendingCookie }),
    }),
    null,
  );
  const verified = await request(
    "/two-factor/verify-backup-code",
    { code: setup.backupCodes[0] },
    pendingCookie,
  );
  assert.equal(verified.status, 200, await verified.clone().text());
  assert.equal(
    ((await verified.clone().json()) as { next: string }).next,
    "/volunteer",
  );
  const verifiedCookie = cookies(verified);
  const session = await auth.api.getSession({
    headers: new Headers({ cookie: verifiedCookie }),
  });
  assert.equal(session?.session.twoFactorVerified, true);
  assert.equal(
    (
      await request(
        "/two-factor/verify-backup-code",
        { code: setup.backupCodes[0] },
        verifiedCookie,
      )
    ).status,
    401,
  );
});

test("authenticator removal requires recent verified sign-in, current TOTP and confirmation before re-enrollment", async () => {
  // Attempts are counted per clock minute, so keep them all in one.
  vi.useFakeTimers({
    toFake: ["Date"],
    now: Math.floor(Date.now() / 60_000) * 60_000,
  });
  const signedIn = await signIn();
  const sibling = cookies(
    await request(
      "/sign-in/email-otp",
      await createSignInOTP(
        bindings.DB,
        bindings.BETTER_AUTH_SECRET,
        "volunteer@example.org",
      ),
    ),
  );
  const enabled = await request(
    "/two-factor/enable",
    { method: "totp" },
    signedIn.cookie,
  );
  const setup = (await enabled.json()) as {
    totpURI: string;
    backupCodes: string[];
  };
  const secret = new URL(setup.totpURI).searchParams.get("secret")!;
  const code = totpFromSetupKey(secret);
  const confirmed = await request(
    "/two-factor/verify-totp",
    { code },
    signedIn.cookie,
  );
  assert.equal(confirmed.status, 200, await confirmed.clone().text());
  const cookie = cookies(confirmed);
  const sessionFor = (cookie: string) =>
    auth.api.getSession({ headers: new Headers({ cookie }) });
  const remove = (body: object, activeCookie = cookie) =>
    request("/two-factor/disable", body, activeCookie);
  const current = await sessionFor(cookie);
  assert.ok(current);
  const removal = { code, confirm: true };
  assert.equal((await remove(removal, "")).status, 401);
  assert.equal((await remove(removal, sibling)).status, 403);
  await bindings.DB.prepare("UPDATE session SET created_at=? WHERE id=?")
    .bind(Date.now() - 601_000, current.session.id)
    .run();
  assert.equal((await remove(removal)).status, 403);
  await bindings.DB.prepare("UPDATE session SET created_at=? WHERE id=?")
    .bind(Date.now(), current.session.id)
    .run();
  assert.equal((await remove({ code })).status, 400);
  assert.equal(
    (
      await remove({
        code: code === "000000" ? "000001" : "000000",
        confirm: true,
      })
    ).status,
    401,
  );
  assert.equal(
    (await remove({ code: setup.backupCodes[0], confirm: true })).status,
    400,
  );
  assert.equal((await sessionFor(cookie))?.user.twoFactorEnabled, true);
  assert.equal(
    (await request("/two-factor/enable", { method: "totp" }, cookie)).status,
    400,
  );
  const removed = await remove({
    code: totpFromSetupKey(secret),
    confirm: true,
  });
  assert.equal(removed.status, 200, await removed.clone().text());
  const replacementCookie = cookies(removed);
  assert.ok(replacementCookie);
  assert.equal(await sessionFor(sibling), null);
  assert.equal(await sessionFor(cookie), null);
  assert.equal(
    (await sessionFor(replacementCookie))?.user.twoFactorEnabled,
    false,
  );
  assert.equal(
    await bindings.DB.prepare("SELECT id FROM two_factor WHERE user_id=?")
      .bind(current.user.id)
      .first(),
    null,
  );
  const replacement = await request(
    "/two-factor/enable",
    { method: "totp" },
    replacementCookie,
  );
  assert.equal(replacement.status, 200, await replacement.clone().text());
  const nextSetup = (await replacement.json()) as { totpURI: string };
  const nextSecret = new URL(nextSetup.totpURI).searchParams.get("secret")!;
  assert.notEqual(nextSecret, secret);
  // Starting setup is not the same as enabling protection.
  assert.equal(
    (await sessionFor(replacementCookie))?.user.twoFactorEnabled,
    false,
  );
  const nextConfirmed = await request(
    "/two-factor/verify-totp",
    { code: totpFromSetupKey(nextSecret) },
    replacementCookie,
  );
  assert.equal(nextConfirmed.status, 200, await nextConfirmed.clone().text());
  const nextCookie = cookies(nextConfirmed);
  assert.equal((await sessionFor(nextCookie))?.user.twoFactorEnabled, true);
  assert.equal(
    (
      await request(
        "/two-factor/verify-backup-code",
        { code: setup.backupCodes[0] },
        nextCookie,
      )
    ).status,
    401,
  );
  assert.equal(
    (await remove({ code: "bad", confirm: true }, nextCookie)).status,
    400,
  );
  // The attempt budget is per account, surviving session/secret rotation.
  assert.equal(
    (
      await remove(
        { code: totpFromSetupKey(nextSecret), confirm: true },
        nextCookie,
      )
    ).status,
    429,
  );
  assert.equal(
    (
      await request(
        "/two-factor/verify-totp",
        { code: totpFromSetupKey(nextSecret) },
        nextCookie,
      )
    ).status,
    429,
  );
});

test("Cloudflare receives the sign-in message in hosted builds and provider errors stay hidden", async () => {
  const email = {
    email: "volunteer@example.org",
    code: "123456",
    url: `${origin}/volunteer/sign-in/complete#email=volunteer%40example.org&otp=123456`,
    id: "test",
  };
  // Only a preview build may show the email; this test build is not one.
  assert.equal(showsSignInEmail("preview"), false);
  for (const environment of ["production", "preview"]) {
    const sender = emailSender((body) => {
      assert.equal(body.subject, "123456 is your sign-in code");
      const text = String(body.text);
      const html = String(body.html);
      assert.ok(text.includes(`Sign in: ${email.url}`));
      assert.match(text, /device that requested it: 123456/);
      const escapedUrl = email.url.replaceAll("&", "&amp;");
      assert.ok(html.includes(`href="${escapedUrl}"`));
      assert.match(html, />Sign in<\/a>/);
      assert.match(html, /font-size:24px[^>]*>123456<\/p>/);
      for (const content of [text, html]) {
        assert.ok(
          content.includes(
            "The code and link expire in 10 minutes and can only be used once.",
          ),
        );
        assert.match(
          content,
          /If you did not request this, you can safely ignore this email/,
        );
      }
      assert.doesNotMatch(text, /public branch preview/);
      assert.deepEqual(body.from, {
        name: "After Hours Outreach",
        email: "accounts@afterhoursoutreach.ca",
      });
      assert.deepEqual(body.to, ["volunteer@example.org"]);
    });
    await sendSignInEmail(sender, email, environment);
    assert.equal(sender.messages.length, 1);
  }
  for (const [code, status] of [
    ["E_RECIPIENT_SUPPRESSED", 503],
    ["E_INTERNAL_SERVER_ERROR", 503],
    ["E_RATE_LIMIT_EXCEEDED", 429],
  ] as const)
    await assert.rejects(
      () =>
        sendSignInEmail(
          emailSender(() => {
            throw emailError(code);
          }),
          email,
          "production",
        ),
      (error: unknown) =>
        error instanceof RequestError &&
        error.status === status &&
        !error.message.includes("PRIVATE"),
    );
});

test("sign-in HTML escapes the code and URL without changing the plain-text alternative", async () => {
  const code = `<123&"'>`;
  const url = `${origin}/volunteer/sign-in/complete#email=test&value="'<tag>`;
  const sender = emailSender((body) => {
    const html = String(body.html);
    const text = String(body.text);
    const escapedUrl = `${origin}/volunteer/sign-in/complete#email=test&amp;value=&quot;&#39;&lt;tag&gt;`;
    assert.equal(html.split(`href="${escapedUrl}"`).length - 1, 1);
    assert.ok(html.includes("&lt;123&amp;&quot;&#39;&gt;"));
    assert.ok(!html.includes(code));
    assert.ok(text.includes(url));
    assert.ok(text.includes(code));
  });
  await sendSignInEmail(
    sender,
    { email: "volunteer@example.org", code, url, id: "escaped" },
    "production",
  );
  assert.equal(sender.messages.length, 1);
});

test("email-change messages contain a verification code rather than a sign-in link", async () => {
  const sender = emailSender((body) => {
    const text = String(body.text);
    const html = String(body.html);
    assert.equal(body.subject, "123456 is your email change code");
    assert.match(text, /account settings[\s\S]*123456/);
    assert.doesNotMatch(text, /Sign in:|sign-in\/complete/);
    assert.match(html, /123456/);
    assert.doesNotMatch(html, /href=|sign-in\/complete/);
  });
  await sendSignInEmail(
    sender,
    {
      email: "new@example.org",
      code: "123456",
      url: `${origin}/volunteer/account`,
      id: "email-change",
      purpose: "change-email",
    },
    "production",
  );
  assert.equal(sender.messages.length, 1);
});

test("local email delivery never sends, even with a configured binding", async () => {
  const email = {
    email: "local@example.org",
    code: "123456",
    url: "http://localhost:4321/volunteer/sign-in/complete#email=local%40example.org&otp=123456",
    id: "local-test",
  };
  for (const sender of [undefined, emailSender()]) {
    const captured = await sendSignInEmail(sender, email, "local");
    assert.deepEqual(captured, email);
    assert.equal(sender?.send.mock.calls.length ?? 0, 0);
  }
});

test("email proofs are never returned in a public response, even by a capture service", async () => {
  auth = createAuth(bindings, "192.0.2.1", {
    sendEmail: async (email) => email,
  });
  const response = await request("/email-otp/send-verification-otp", {
    email: "capture@example.org",
    type: "sign-in",
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as Record<string, unknown>;
  assert.deepEqual(body, { success: true });
});

test("origins and redirect targets are checked; JSON bodies are bounded even without Content-Length", async () => {
  for (const originHeader of ["https://evil.example", "null", ""])
    assert.throws(
      () =>
        requireSameOrigin(
          new Request(origin, { headers: { origin: originHeader } }),
          origin,
        ),
      /website/,
    );
  for (const value of [
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/volunteer/sign-in",
    "/api/v1/auth/get-session",
    "/events-other",
    "/applications-other",
    "/volunteers-other",
    "/manage/events-other",
    "/manage/volunteers-other",
    "/manage/applications-other",
    "/manage/unrelated",
    "/register",
    "/volunteer/register",
    "/patrols",
    "/manage/events?occurrence=a%2Fb",
    "/manage/applications?approval=awaiting&q=Alex",
    "/manage/volunteers?q=Alex",
    "/manage/volunteers/alex",
    "/volunteer/volunteers?q=Alex",
    "/volunteer/volunteers/alex?returnTo=%2Fvolunteers",
  ])
    assert.equal(safeReturnTo(value), "/volunteer/account");
  for (const [value, expected] of [
    [
      "/events?type=patrol&occurrence=a%2Fb",
      "/events?type=patrol&occurrence=a%2Fb",
    ],
    ["/volunteer?type=orientation", "/events?type=orientation"],
    [
      "/volunteers?approval=awaiting&q=Alex+Lee",
      "/volunteers?approval=awaiting&q=Alex+Lee",
    ],
    [
      "/volunteers/alex?returnTo=%2Fvolunteers",
      "/volunteers/alex?returnTo=%2Fvolunteers",
    ],
    ["/events?occurrence=a%2Fb", "/events?occurrence=a%2Fb"],
    ["/events?view=volunteer", "/events?view=volunteer"],
    [
      "/applications?approval=awaiting&q=Alex",
      "/applications?approval=awaiting&q=Alex",
    ],
    ["/documents", "/documents"],
    ["/apply?step=review", "/apply?step=review"],
    ["/volunteer/account?tab=sessions", "/volunteer/account?tab=sessions"],
    ["/applications?q=Alex", "/applications?q=Alex"],
    [
      "/applications/alex?returnTo=%2Fapplications%3Fq%3DAlex",
      "/applications/alex?returnTo=%2Fapplications%3Fq%3DAlex",
    ],
  ])
    assert.equal(safeReturnTo(value), expected);
  const request = new Request(origin, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ answer: "x".repeat(1000) }),
  });
  await assert.rejects(
    () => readJson(request, 100),
    (error: unknown) => error instanceof RequestError && error.status === 413,
  );
});
