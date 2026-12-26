import assert from "node:assert/strict";
import { beforeEach, test } from "vitest";
import { env } from "cloudflare:workers";
import { addCalendarDays, vancouverInput } from "../src/data/event-time";
import { applicationDraftAnswersSchema } from "../src/data/application-draft";
import { processApplicationReminders } from "../src/server/application-reminders";
import { deleteUnfinishedApplications } from "../src/server/db/application-reminders";
import { listAuditLog } from "../src/server/db/audit-log";
import type { Actor } from "../src/server/db/access";
import { emailError, emailSender } from "./helpers/email-sender";

const day = 86_400_000;
const start = Date.parse("2026-11-20T16:00:00Z"); // The daily run, in Vancouver's morning.
const date = (instant: number) => vancouverInput(instant).slice(0, 10);

let failure: string | undefined;
let provider: ReturnType<typeof emailSender>;
const bindings = () => ({
  DB: env.DB,
  APP_ENV: "production",
  AUTH_BASE_URL: "https://afterhoursoutreach.ca",
  BETTER_AUTH_SECRET: "runtime-only-reminder-test-secret",
  EMAIL: provider,
});
const run = (now: number, daily = true) =>
  processApplicationReminders(bindings(), daily, provider, now);
/** The daily run plus enough hourly ones to send everything queued. */
async function runDay(now: number) {
  const result = await run(now);
  for (let hour = 1; hour <= 3; hour++)
    await run(now + hour * 3_600_000, false);
  return result;
}
const recipients = () =>
  provider.messages.map((message) => String(message.to)).sort();
const subjects = () =>
  provider.messages.map((message) => String(message.subject));
const count = (table: string) =>
  env.DB.prepare(`SELECT count(*) AS count FROM ${table}`).first("count");
const drafts = async () =>
  (
    await env.DB.prepare(
      "SELECT user_id FROM application_draft ORDER BY user_id",
    ).all<{ user_id: string }>()
  ).results.map((row) => row.user_id);

async function addUser(id: string, role = "volunteer") {
  await env.DB.prepare(
    "INSERT INTO user (id, name, email, email_verified, role, created_at, updated_at) VALUES (?, '', ?, 1, ?, 0, 0)",
  )
    .bind(id, `${id}@example.org`, role)
    .run();
}
async function addDraft(id: string, editedAt: number, existing = false) {
  if (!existing) await addUser(id);
  await env.DB.prepare(
    `INSERT INTO application_draft (user_id, version, revision, answers, updated_at) VALUES (?, 1, ?, ?, ?)`,
  )
    .bind(
      id,
      crypto.randomUUID(),
      JSON.stringify(
        applicationDraftAnswersSchema.parse({
          firstName: "Private",
          medicalConditions: "Private condition",
        }),
      ),
      editedAt,
    )
    .run();
}
const editDraft = (id: string, editedAt: number) =>
  env.DB.prepare(
    "UPDATE application_draft SET updated_at = ? WHERE user_id = ?",
  )
    .bind(editedAt, id)
    .run();
async function addApplication(
  id: string,
  submittedAt: number,
  status: {
    naloxone?: number;
    active?: number;
    approved?: number;
    rejected?: string;
    editedAt?: number;
    role?: string;
    existing?: boolean;
  } = {},
) {
  if (!status.existing) await addUser(id, status.role);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO profile (user_id, preferred_name, phone, birth_date, emergency_contact_name,
        emergency_contact_phone, emergency_contact_relationship, heard_about_us, motivation, teams,
        medical_certification, training_experience, naloxone_completed_at, registered_at, updated_at)
      VALUES (?, 'Sample', '555', '2000-01-01', 'Contact', '555', 'Friend', 'Friend', 'Help', '["outreach"]', '', '', ?, ?, ?)`,
    ).bind(
      id,
      status.naloxone ?? null,
      submittedAt,
      status.editedAt ?? submittedAt,
    ),
    env.DB.prepare(
      "INSERT INTO volunteer_status (user_id, active, registration_approved, application_rejection_reason, updated_at) VALUES (?, ?, ?, ?, 0)",
    ).bind(
      id,
      status.active ?? 1,
      status.approved ?? 0,
      status.rejected ?? null,
    ),
  ]);
}

beforeEach(() => {
  failure = undefined;
  provider = emailSender(() => {
    if (failure) throw emailError(failure);
  });
});

test("a draft is reminded once after 3 days, then deleted after the promised date with one email", async () => {
  await addDraft("robin", start);
  await runDay(start + 2 * day);
  assert.deepEqual(recipients(), []);
  for (let days = 3; days <= 30; days++) await run(start + days * day);
  assert.deepEqual(subjects(), ["Finish your volunteer application"]);
  const { text } = provider.messages[0];
  assert.match(String(text), /by December 20, 2026/);
  assert.match(String(text), /https:\/\/afterhoursoutreach\.ca\/apply$/);
  // December 20 itself still belongs to the applicant.
  assert.equal(date(start + 30 * day), "2026-12-20");
  assert.deepEqual(await drafts(), ["robin"]);
  assert.equal((await run(start + 31 * day)).deleted, 1);
  assert.deepEqual(await drafts(), []);
  assert.deepEqual(subjects().slice(1), [
    "Your volunteer application was deleted",
  ]);
  assert.deepEqual(recipients(), ["robin@example.org", "robin@example.org"]);
  assert.doesNotMatch(JSON.stringify(provider.messages), /Private/);
  // Old tabs and devices see the same marker as a discard, with no answers left.
  const marker = await env.DB.prepare(
    "SELECT generation FROM application_draft_generation WHERE user_id = 'robin'",
  ).first<string>("generation");
  assert.match(marker!, /^[0-9a-f-]{36}$/);
  assert.equal(await count("application_reminder"), 0);
  // The account remains, and starting again starts a new wait.
  await addDraft("robin", start + 32 * day, true);
  await runDay(start + 34 * day);
  assert.equal(provider.messages.length, 2);
  await runDay(start + 35 * day);
  assert.equal(provider.messages.length, 3);
});

test("applications already older than a month are reminded first and keep the full 27 days", async () => {
  for (let index = 0; index < 4; index++) {
    await addDraft(`old-${index}`, start - (31 + index * 60) * day);
    await addApplication(`sent-${index}`, start - (31 + index * 60) * day);
  }
  const first = await run(start);
  assert.deepEqual(
    [first.queued, first.sent, first.deleted],
    [8, 5, 0], // The rest follow in the hourly runs.
  );
  await run(start + 3_600_000, false);
  assert.equal(provider.messages.length, 8);
  assert.equal(addCalendarDays(date(start), 27), "2026-12-17");
  for (const { text } of provider.messages)
    assert.match(String(text), /by December 17, 2026/);
  for (const days of [1, 10, 26, 27]) {
    const result = await run(start + days * day);
    assert.deepEqual([result.sent, result.deleted], [0, 0]);
  }
  assert.equal((await runDay(start + 28 * day)).deleted, 8);
  assert.equal(provider.messages.length, 16);
  assert.equal(await count("profile"), 0);
  assert.deepEqual(await drafts(), []);
});

test("changing or submitting after the reminder cancels the deletion", async () => {
  await addDraft("edited", start);
  await addDraft("submitted", start);
  await runDay(start + 3 * day);
  await editDraft("edited", start + 29 * day);
  await env.DB.prepare(
    "DELETE FROM application_draft WHERE user_id = 'submitted'",
  ).run();
  await addApplication("submitted", start + 29 * day, {
    naloxone: start + 29 * day,
    existing: true,
  });
  for (const days of [31, 35, 60, 400])
    assert.equal(
      await deleteUnfinishedApplications(env.DB, start + days * day),
      0,
      `${days} days`,
    );
  // The edit starts a new wait with its own reminder and date.
  await runDay(start + 32 * day);
  assert.equal(recipients().filter((to) => to.startsWith("edited")).length, 2);
  assert.match(String(provider.messages.at(-1)!.text), /by January 18, 2027/);
  assert.equal((await runDay(start + 60 * day)).deleted, 1);
  assert.equal(await count("profile"), 1);
});

test("a sent form still waiting on Naloxone 101 is deleted by the same rule, and nothing else is", async () => {
  const old = start - 60 * day;
  await addApplication("waiting", old);
  await addApplication("confirmed", old);
  await addApplication("ready", old, { naloxone: old });
  await addApplication("approved", old, { approved: 1 });
  await addApplication("rejected", old, { rejected: "Not yet." });
  await addApplication("resubmitted", old, { naloxone: old, editedAt: old });
  await addApplication("inactive", old, { active: 0 });
  await addApplication("organizer", old, { role: "organizer" });
  await addApplication("revoked", old);
  await addApplication("registered", old);
  await addApplication("recent", start - 2 * day);
  await env.DB.batch([
    env.DB.prepare("UPDATE user SET name = 'Waiting W.' WHERE id = 'waiting'"),
    // An organizer once decided on this one, so it is a volunteer record.
    env.DB.prepare(
      `INSERT INTO audit_log (id, actor_id, subject_id, action, changed_fields, created_at)
      VALUES ('decision', 'organizer', 'revoked', 'approval_changed', '["applicationApproved"]', 0),
        ('view', 'organizer', 'waiting', 'profile_viewed', NULL, 0)`,
    ),
    env.DB.prepare(
      `INSERT INTO event (id, type, starts_at, meeting_point, spots, created_by, created_at, updated_at)
      VALUES ('past', 'patrol', 0, 'Sample', 10, 'organizer', 0, 0)`,
    ),
    env.DB.prepare(
      `INSERT INTO signup (id, event_id, user_id, status, created_at, updated_at)
      VALUES ('signup', 'past', 'registered', 'cancelled', 0, 0)`,
    ),
    env.DB.prepare(
      `INSERT INTO medic_certification_notification (id, user_id, expiry, kind, created_at)
      VALUES ('medic', 'waiting', '2026-11-30', 'warning', 0)`,
    ),
  ]);
  await runDay(start);
  assert.deepEqual(recipients(), [
    "confirmed@example.org",
    "waiting@example.org",
  ]);
  const { subject, text } = provider.messages[0];
  assert.equal(subject, "One step left in your volunteer application");
  assert.match(String(text), /don't confirm it by December 17, 2026/);
  assert.match(String(text), /https:\/\/afterhoursoutreach\.ca\/volunteer$/);
  await env.DB.prepare(
    "UPDATE profile SET naloxone_completed_at = ? WHERE user_id = 'confirmed'",
  )
    .bind(start + 27 * day)
    .run();
  assert.equal((await run(start + 27 * day)).deleted, 0);
  assert.equal((await run(start + 28 * day)).deleted, 1);
  assert.deepEqual(subjects().slice(-1), [
    "Your volunteer application was deleted",
  ]);
  assert.equal(await count("profile WHERE user_id = 'waiting'"), 0);
  assert.equal(await count("profile"), 10);
  assert.equal(await count("volunteer_status"), 10);
  assert.equal(await count("medic_certification_notification"), 0);
  // The sign-in account stays, without the name that came from the answers.
  assert.equal(
    await env.DB.prepare("SELECT name FROM user WHERE id = 'waiting'").first(
      "name",
    ),
    "",
  );
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE profile SET naloxone_completed_at = 0 WHERE user_id = 'organizer'",
    ),
    env.DB.prepare(
      `INSERT INTO session (id, user_id, token, expires_at, created_at, updated_at)
      VALUES ('session', 'organizer', 'token', ?, 0, 0)`,
    ).bind(Date.now() + day),
  ]);
  const organizer = {
    id: "organizer",
    role: "organizer",
    sessionId: "session",
    active: true,
    applicationSubmitted: true,
    applicationApproved: true,
    applicationComplete: true,
    twoFactorEnabled: false,
    twoFactorVerified: false,
  } as Actor;
  const { entries } = await listAuditLog(env.DB, organizer);
  assert.equal(
    entries.find((entry) => entry.id === "view")?.subjectName,
    "Deleted application",
  );
});

test("no application is deleted without a sent reminder, and unclear or concurrent sends never repeat", async () => {
  await addDraft("robin", start - 90 * day);
  failure = "E_EMAIL_SENDING_NOT_READY";
  await runDay(start);
  assert.equal(provider.send.mock.calls.length, 1); // One rejected try a day.
  await run(start + 40 * day);
  assert.equal(provider.send.mock.calls.length, 2);
  assert.deepEqual(await drafts(), ["robin"]);
  failure = undefined;
  await Promise.all([run(start + 41 * day), run(start + 41 * day)]);
  assert.equal(provider.messages.length, 1);
  assert.equal((await run(start + 68 * day)).deleted, 0);
  // Two overlapping runs delete once and send one message.
  await Promise.all([run(start + 69 * day), run(start + 69 * day)]);
  assert.deepEqual(await drafts(), []);
  assert.equal(provider.messages.length, 2);

  await addDraft("sam", start + 40 * day);
  failure = "E_INTERNAL_SERVER_ERROR"; // It may have been delivered.
  await run(start + 71 * day);
  failure = undefined;
  await runDay(start + 73 * day);
  assert.equal(provider.messages.length, 2);
  assert.deepEqual(await drafts(), ["sam"]);
});

test("a deletion message is retried when rejected, sent once, and never kept", async () => {
  for (const id of ["robin", "sam", "casey"])
    await addDraft(id, start - 90 * day);
  await runDay(start);
  assert.equal(provider.messages.length, 3);
  failure = "E_RECIPIENT_SUPPRESSED";
  assert.equal((await run(start + 28 * day)).deleted, 3);
  assert.equal(await count("application_reminder"), 3);
  await env.DB.prepare(
    "UPDATE user SET deleted_at = 1, email = 'gone@account.invalid' WHERE id = 'casey'",
  ).run();
  failure = undefined;
  await runDay(start + 29 * day);
  await runDay(start + 30 * day);
  assert.deepEqual(recipients().slice(-2).length, 2);
  assert.equal(provider.messages.length, 5);
  assert.equal(await count("application_reminder WHERE user_id <> 'casey'"), 0);
  await run(start + 36 * day);
  assert.equal(await count("application_reminder"), 0);
});

test("reminders leave email for sign-in codes and never run outside production", async () => {
  await addDraft("robin", start - 90 * day);
  for (const APP_ENV of ["local", "preview"])
    assert.deepEqual(
      await processApplicationReminders(
        { ...bindings(), APP_ENV },
        true,
        provider,
        start,
      ),
      { skipped: true },
    );
  const { emailBudgetKeys } = await import("../src/server/db/rate-limits");
  const { key, expiresAt } = await emailBudgetKeys(
    bindings().BETTER_AUTH_SECRET,
    Date.now(),
  );
  await env.DB.prepare(
    "INSERT INTO auth_rate_limit (key, count, expires_at) VALUES (?, 100, ?)",
  )
    .bind(key, expiresAt)
    .run();
  await run(start);
  assert.equal(provider.send.mock.calls.length, 0);
  await env.DB.prepare("UPDATE auth_rate_limit SET count = 99").run();
  await run(start + 3_600_000, false);
  assert.equal(provider.messages.length, 1);
});
