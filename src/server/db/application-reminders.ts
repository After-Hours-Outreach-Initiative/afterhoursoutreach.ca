import type { EmailOutcome } from "../email";
import { addCalendarDays, vancouverInput } from "../../data/event-time";
import { applicationStatusSql } from "./sql";

export const reminderDays = 7;
export const draftRetentionDays = 30;
/** The whole wait after a reminder, including for drafts already past 30 days. */
const noticeDays = draftRetentionDays - reminderDays;
const dayMs = 86_400_000;
const retryMs = 20 * 3_600_000;
const leaseMs = 60_000;

export type ReminderStep = "answers" | "naloxone";
const vancouverDate = (instant: number) => vancouverInput(instant).slice(0, 10);

const reachable = "u.deleted_at IS NULL AND u.email_verified = 1";
// Every current wait, as (user_id, waiting_since). A submitted application, whatever
// its decision, is never an unfinished draft. The second kind is the organizers'
// "In Progress" status: it is reminded once per submission and never deleted.
const waits: Record<ReminderStep, string> = {
  answers: `SELECT d.user_id, d.updated_at AS waiting_since
    FROM application_draft d JOIN user u ON u.id = d.user_id
    WHERE ${reachable} AND d.updated_at <= ?
      AND NOT EXISTS (SELECT 1 FROM profile WHERE user_id = d.user_id)`,
  naloxone: `SELECT p.user_id, p.registered_at AS waiting_since
    FROM profile p JOIN user u ON u.id = p.user_id
    JOIN volunteer_status v ON v.user_id = p.user_id
    WHERE ${reachable} AND max(p.registered_at, p.updated_at) <= ?
      AND v.active = 1 AND v.patrol_approved = 0 AND u.role = 'volunteer'
      AND (${applicationStatusSql}) = 'in-progress'`,
};
const steps = Object.keys(waits) as ReminderStep[];
const waiting = `CASE r.step ${steps
  .map(
    (step) =>
      `WHEN '${step}' THEN EXISTS (SELECT 1 FROM (${waits[step]}) w
        WHERE w.user_id = r.user_id AND w.waiting_since = r.waiting_since)`,
  )
  .join(" ")} END`;
const waitingSince = (now: number) =>
  steps.map(() => now - reminderDays * dayMs);

/** Record who has waited a week. A newer draft edit replaces the earlier wait. */
export async function queueApplicationReminders(
  db: Env["DB"],
  now = Date.now(),
) {
  const results = await db.batch(
    steps.map((step) =>
      db
        .prepare(
          `INSERT INTO application_reminder (user_id, step, waiting_since, created_at)
      SELECT w.user_id, '${step}', w.waiting_since, ? FROM (${waits[step]}) w WHERE true
      ON CONFLICT(user_id, step) DO UPDATE SET waiting_since = excluded.waiting_since,
        created_at = excluded.created_at, status = 'pending', finish_by = NULL,
        attempted_at = NULL, lease_token = NULL, lease_until = NULL, sent_at = NULL
      WHERE waiting_since <> excluded.waiting_since`,
        )
        .bind(now, now - reminderDays * dayMs),
    ),
  );
  return results.reduce((count, result) => count + result.meta.changes, 0);
}

export interface ApplicationReminder {
  user_id: string;
  step: ReminderStep;
  waiting_since: number;
  email: string;
}

export async function pendingApplicationReminders(
  db: Env["DB"],
  now: number,
  limit: number,
) {
  // A send interrupted mid-request may have been accepted: never resend it.
  await db
    .prepare(
      `UPDATE application_reminder SET status = 'expired', lease_token = NULL, lease_until = NULL
      WHERE status = 'sending' AND lease_until <= ?`,
    )
    .bind(now)
    .run();
  return (
    await db
      .prepare(
        `SELECT r.user_id, r.step, r.waiting_since, u.email
      FROM application_reminder r JOIN user u ON u.id = r.user_id
      WHERE r.status = 'pending' AND coalesce(r.attempted_at, 0) <= ? AND ${waiting}
      ORDER BY r.attempted_at IS NOT NULL, r.created_at, r.waiting_since, r.user_id LIMIT ?`,
      )
      .bind(now - retryMs, ...waitingSince(now), limit)
      .all<ApplicationReminder>()
  ).results;
}

/** Rechecks the wait and address in the same write that fixes the promised date. */
export function claimApplicationReminder(
  db: Env["DB"],
  row: ApplicationReminder,
  token: string,
  now: number,
) {
  const unchanged = addCalendarDays(
    vancouverDate(row.waiting_since),
    draftRetentionDays,
  );
  const notice = addCalendarDays(vancouverDate(now), noticeDays);
  return db
    .prepare(
      `UPDATE application_reminder AS r SET status = 'sending', lease_token = ?, lease_until = ?,
        attempted_at = ?,
        finish_by = CASE WHEN step = 'answers' THEN ? END
      WHERE r.user_id = ? AND r.step = ? AND r.waiting_since = ? AND r.status = 'pending' AND ${waiting}
        AND EXISTS (SELECT 1 FROM user WHERE id = r.user_id AND email = ?)
      RETURNING finish_by AS finishBy`,
    )
    .bind(
      token,
      now + leaseMs,
      now,
      unchanged > notice ? unchanged : notice,
      row.user_id,
      row.step,
      row.waiting_since,
      ...waitingSince(now),
      row.email,
    )
    .first<{ finishBy: string | null }>();
}

/**
 * A rejected send stays pending and is retried about once a day, so its draft is
 * kept. An unconfirmed send may have arrived: it is final, to avoid duplicates.
 */
export function finishApplicationReminder(
  db: Env["DB"],
  row: ApplicationReminder,
  token: string,
  outcome: EmailOutcome,
  now: number,
) {
  const sent = outcome === "sent";
  return db
    .prepare(
      `UPDATE application_reminder SET status = ?, sent_at = ?, lease_token = NULL, lease_until = NULL
      WHERE user_id = ? AND step = ? AND status = 'sending' AND lease_token = ?`,
    )
    .bind(
      sent ? "sent" : outcome === "unconfirmed" ? "expired" : "pending",
      sent ? now : null,
      row.user_id,
      row.step,
      token,
    )
    .run();
}

/**
 * Delete drafts whose promised date has passed. Like a discard, this changes the
 * draft's generation (a trigger removes the answers), so an old tab or another
 * device can't bring them back. Every condition is rechecked in each write.
 */
export async function deleteExpiredDrafts(
  db: Env["DB"],
  now = Date.now(),
  limit = 100,
) {
  const expired = `FROM application_draft d
    JOIN application_reminder r ON r.user_id = d.user_id AND r.step = 'answers'
      AND r.waiting_since = d.updated_at
    WHERE r.status IN ('sent', 'expired') AND r.finish_by < ? AND d.updated_at <= ?
      AND NOT EXISTS (SELECT 1 FROM profile WHERE user_id = d.user_id)`;
  const values = [vancouverDate(now), now - draftRetentionDays * dayMs];
  const { results } = await db
    .prepare(`SELECT d.user_id ${expired} ORDER BY d.updated_at LIMIT ?`)
    .bind(...values, limit)
    .all<{ user_id: string }>();
  let deleted = 0;
  for (const { user_id } of results) {
    const row = await db
      .prepare(
        `INSERT INTO application_draft_generation (user_id, generation)
        SELECT d.user_id, ? ${expired} AND d.user_id = ?
        ON CONFLICT(user_id) DO UPDATE SET generation = excluded.generation
        RETURNING user_id`,
      )
      .bind(crypto.randomUUID(), ...values, user_id)
      .first();
    if (row) deleted++;
  }
  // The record only matters while its draft exists.
  await db
    .prepare(
      `DELETE FROM application_reminder WHERE step = 'answers' AND status <> 'sending'
      AND NOT EXISTS (SELECT 1 FROM application_draft WHERE user_id = application_reminder.user_id)`,
    )
    .run();
  return deleted;
}
