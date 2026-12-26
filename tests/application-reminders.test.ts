import assert from "node:assert/strict";
import { beforeEach, test } from "vitest";
import { env } from "cloudflare:workers";
import { addCalendarDays, vancouverInput } from "../src/data/event-time";
import { applicationDraftAnswersSchema } from "../src/data/application-draft";
import { processApplicationReminders } from "../src/server/application-reminders";
import { deleteExpiredDrafts } from "../src/server/db/application-reminders";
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
  } = {},
) {
  await addUser(id, status.role);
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

test("a draft is reminded once after 7 days and deleted only after the promised date", async () => {
  await addDraft("robin", start);
  await runDay(start + 6 * day);
  assert.deepEqual(recipients(), []);
  for (let days = 7; days <= 30; days++) await run(start + days * day);
  assert.deepEqual(recipients(), ["robin@example.org"]);
  const { subject, text } = provider.messages[0];
  assert.equal(subject, "Finish your volunteer application");
  assert.match(String(text), /by December 20, 2026/);
  assert.match(String(text), /https:\/\/afterhoursoutreach\.ca\/apply$/);
  assert.doesNotMatch(JSON.stringify(provider.messages), /Private/);
  // December 20 itself still belongs to the applicant.
  assert.equal(date(start + 30 * day), "2026-12-20");
  assert.deepEqual(await drafts(), ["robin"]);
  assert.equal((await run(start + 31 * day)).deleted, 1);
  assert.deepEqual(await drafts(), []);
  // Old tabs and devices see the same marker as a discard, with no answers left.
  const marker = await env.DB.prepare(
    "SELECT generation FROM application_draft_generation WHERE user_id = 'robin'",
  ).first<string>("generation");
  assert.match(marker!, /^[0-9a-f-]{36}$/);
  assert.equal(
    await env.DB.prepare(
      "SELECT count(*) AS count FROM application_reminder",
    ).first("count"),
    0,
  );
  // The account remains, and starting again starts a new wait.
  await addDraft("robin", start + 32 * day, true);
  await runDay(start + 33 * day);
  assert.equal(provider.messages.length, 1);
  await runDay(start + 39 * day);
  assert.equal(provider.messages.length, 2);
});

test("drafts already older than a month are reminded first and keep the full 23 days", async () => {
  for (let index = 0; index < 7; index++)
    await addDraft(`old-${index}`, start - (31 + index * 60) * day);
  const first = await run(start);
  assert.deepEqual(
    [first.queued, first.sent, first.deleted],
    [7, 5, 0], // The rest follow in the hourly runs.
  );
  await run(start + 3_600_000, false);
  assert.equal(provider.messages.length, 7);
  const lastDate = addCalendarDays(date(start), 23);
  assert.equal(lastDate, "2026-12-13");
  for (const { text } of provider.messages)
    assert.match(String(text), /by December 13, 2026/);
  for (let days = 1; days <= 23; days++) {
    const result = await run(start + days * day);
    assert.deepEqual([result.sent, result.deleted], [0, 0]);
  }
  assert.equal((await run(start + 24 * day)).deleted, 7);
});

test("editing or submitting after the reminder cancels the deletion", async () => {
  await addDraft("edited", start);
  await addDraft("submitted", start);
  await runDay(start + 7 * day);
  await editDraft("edited", start + 29 * day);
  // Even if a draft row were left behind, a submitted application is never expired.
  await env.DB.prepare(
    `INSERT INTO profile (user_id, preferred_name, phone, birth_date, emergency_contact_name,
      emergency_contact_phone, emergency_contact_relationship, heard_about_us, motivation, teams,
      medical_certification, training_experience, registered_at, updated_at)
    VALUES ('submitted', 'Sample', '555', '2000-01-01', 'Contact', '555', 'Friend', 'Friend', 'Help', '[]', '', '', ?, ?)`,
  )
    .bind(start + 29 * day, start + 29 * day)
    .run();
  for (const days of [31, 35, 60])
    assert.equal(
      await deleteExpiredDrafts(env.DB, start + days * day),
      0,
      `${days} days`,
    );
  assert.deepEqual(await drafts(), ["edited", "submitted"]);
  // The edit starts a new wait with its own reminder and date.
  await runDay(start + 36 * day);
  assert.equal(recipients().filter((to) => to.startsWith("edited")).length, 2);
  assert.match(String(provider.messages.at(-1)!.text), /by January 18, 2027/);
});

test("a submitted application waiting on Naloxone 101 is reminded once and never deleted", async () => {
  const old = start - 60 * day;
  await addApplication("waiting", old);
  await addApplication("ready", old, { naloxone: old });
  await addApplication("approved", old, { approved: 1 });
  await addApplication("rejected", old, { rejected: "Not yet." });
  await addApplication("inactive", old, { active: 0 });
  await addApplication("organizer", old, { role: "organizer" });
  await addApplication("resubmitted", old, { editedAt: start - day });
  await addApplication("recent", start - 6 * day);
  await runDay(start);
  assert.deepEqual(recipients(), ["waiting@example.org"]);
  const { subject, text } = provider.messages[0];
  assert.equal(subject, "One step left in your volunteer application");
  assert.match(String(text), /Naloxone 101/);
  assert.doesNotMatch(String(text), /delete/);
  assert.match(String(text), /https:\/\/afterhoursoutreach\.ca\/volunteer$/);
  await env.DB.prepare(
    "UPDATE profile SET updated_at = ? WHERE user_id = 'waiting'",
  )
    .bind(start + day)
    .run();
  for (const days of [31, 60, 400])
    assert.equal((await run(start + days * day)).deleted, 0);
  assert.equal(recipients().filter((to) => to.startsWith("waiting")).length, 1);
  assert.equal(
    await env.DB.prepare("SELECT count(*) AS count FROM profile").first(
      "count",
    ),
    8,
  );
});

test("no draft is deleted without a sent reminder, and unclear or concurrent sends never repeat", async () => {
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
  const promised = addCalendarDays(date(start + 41 * day), 23);
  assert.equal(
    await env.DB.prepare("SELECT finish_by FROM application_reminder").first(
      "finish_by",
    ),
    promised,
  );
  assert.equal((await run(start + 64 * day)).deleted, 0);
  assert.equal((await run(start + 65 * day)).deleted, 1);

  await addDraft("sam", start);
  failure = "E_INTERNAL_SERVER_ERROR"; // It may have been delivered.
  await run(start + 70 * day);
  failure = undefined;
  await runDay(start + 72 * day);
  assert.equal(provider.messages.length, 1);
  assert.deepEqual(await drafts(), ["sam"]);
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
