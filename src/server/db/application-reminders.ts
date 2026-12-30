import type { EmailOutcome } from "../email";
import { addCalendarDays, vancouverInput } from "../../data/event-time";
import { applicationStatusSql } from "./sql";

/** Days without a change before the reminder, and before deletion. */
export const reminderDays = 3;
export const deletionDays = 30;
/** The whole wait after a reminder, including for applications already older. */
const noticeDays = deletionDays - reminderDays;
const dayMs = 86_400_000;
const retryMs = 20 * 3_600_000;
const leaseMs = 60_000;
/** Stop trying to tell a rejecting address about a deletion. */
const giveUpMs = 7 * dayMs;

const vancouverDate = (instant: number) => vancouverInput(instant).slice(0, 10);

const reachable = "u.deleted_at IS NULL AND u.email_verified = 1";
/**
 * Every unfinished application, as (user_id, waiting_since). `waiting_since` is
 * its last change, so any change starts a new wait.
 * - draft: a draft whose form was never sent.
 * - submitted: the organizers' "In Progress" status. Anyone who has ever had an
 *   organizer decision or a sign-up is a volunteer record, not an unfinished one.
 */
const unfinished = {
  draft: `SELECT d.user_id, d.updated_at AS waiting_since
    FROM application_draft d JOIN user u ON u.id = d.user_id
    WHERE ${reachable} AND d.updated_at <= ?
      AND NOT EXISTS (SELECT 1 FROM profile WHERE user_id = d.user_id)`,
  submitted: `SELECT p.user_id, max(p.registered_at, p.updated_at) AS waiting_since
    FROM profile p JOIN user u ON u.id = p.user_id
    JOIN volunteer_status v ON v.user_id = p.user_id
    WHERE ${reachable} AND max(p.registered_at, p.updated_at) <= ?
      AND v.active = 1 AND v.patrol_approved = 0 AND u.role = 'volunteer'
      AND (${applicationStatusSql}) = 'in-progress'
      AND NOT EXISTS (SELECT 1 FROM signup WHERE user_id = p.user_id)
      AND NOT EXISTS (SELECT 1 FROM audit_log WHERE subject_id = p.user_id
        AND action NOT IN ('profile_viewed', 'profile_updated'))`,
};
type UnfinishedStep = keyof typeof unfinished;
const steps = Object.keys(unfinished) as UnfinishedStep[];
/** `deleted` is the message that an application was deleted, not a wait. */
export type ReminderStep = UnfinishedStep | "deleted";

/** Still unfinished and unchanged. Binds the latest allowed change once per step. */
const unchanged = steps
  .map(
    (step) => `WHEN '${step}' THEN EXISTS (SELECT 1 FROM (${unfinished[step]}) w
      WHERE w.user_id = r.user_id AND w.waiting_since = r.waiting_since)`,
  )
  .join(" ");
const unchangedSince = (now: number, days: number) =>
  steps.map(() => now - days * dayMs);
const sendable = `CASE r.step ${unchanged} WHEN 'deleted' THEN EXISTS
  (SELECT 1 FROM user u WHERE u.id = r.user_id AND ${reachable}) END`;

/** Record who is due a reminder. A newer change replaces the earlier wait. */
export async function queueApplicationReminders(
  db: Env["DB"],
  now = Date.now(),
) {
  const results = await db.batch(
    steps.map((step) =>
      db
        .prepare(
          `INSERT INTO application_reminder (user_id, step, waiting_since, created_at)
      SELECT w.user_id, '${step}', w.waiting_since, ? FROM (${unfinished[step]}) w WHERE true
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
  await db.batch([
    // A send interrupted mid-request may have been accepted: never resend it.
    db
      .prepare(
        `UPDATE application_reminder SET status = 'expired', lease_token = NULL, lease_until = NULL
        WHERE status = 'sending' AND lease_until <= ?`,
      )
      .bind(now),
    db
      .prepare(
        `DELETE FROM application_reminder WHERE step = 'deleted'
        AND (status = 'expired' OR (status = 'pending' AND attempted_at IS NOT NULL AND created_at <= ?))`,
      )
      .bind(now - giveUpMs),
  ]);
  return (
    await db
      .prepare(
        `SELECT r.user_id, r.step, r.waiting_since, u.email
      FROM application_reminder r JOIN user u ON u.id = r.user_id
      WHERE r.status = 'pending' AND coalesce(r.attempted_at, 0) <= ? AND ${sendable}
      ORDER BY r.attempted_at IS NOT NULL, r.step <> 'deleted', r.created_at,
        r.waiting_since, r.user_id LIMIT ?`,
      )
      .bind(now - retryMs, ...unchangedSince(now, reminderDays), limit)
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
  const due = addCalendarDays(vancouverDate(row.waiting_since), deletionDays);
  const notice = addCalendarDays(vancouverDate(now), noticeDays);
  return db
    .prepare(
      `UPDATE application_reminder AS r SET status = 'sending', lease_token = ?, lease_until = ?,
        attempted_at = ?, finish_by = CASE WHEN step <> 'deleted' THEN ? END
      WHERE r.user_id = ? AND r.step = ? AND r.waiting_since = ? AND r.status = 'pending' AND ${sendable}
        AND EXISTS (SELECT 1 FROM user WHERE id = r.user_id AND email = ?)
      RETURNING finish_by AS finishBy`,
    )
    .bind(
      token,
      now + leaseMs,
      now,
      due > notice ? due : notice,
      row.user_id,
      row.step,
      row.waiting_since,
      ...unchangedSince(now, reminderDays),
      row.email,
    )
    .first<{ finishBy: string | null }>();
}

/**
 * A rejected send stays pending and is retried about once a day, so an application
 * is never deleted without its reminder. An unconfirmed send may have arrived: it
 * is final, to avoid duplicates. Nothing is kept once a deletion message is done.
 */
export function finishApplicationReminder(
  db: Env["DB"],
  row: ApplicationReminder,
  token: string,
  outcome: EmailOutcome,
  now: number,
) {
  const claim =
    "WHERE user_id = ? AND step = ? AND status = 'sending' AND lease_token = ?";
  const sent = outcome === "sent";
  const final = sent || outcome === "unconfirmed";
  if (final && row.step === "deleted")
    return db
      .prepare(`DELETE FROM application_reminder ${claim}`)
      .bind(row.user_id, row.step, token)
      .run();
  return db
    .prepare(
      `UPDATE application_reminder SET status = ?, sent_at = ?, lease_token = NULL, lease_until = NULL ${claim}`,
    )
    .bind(
      sent ? "sent" : final ? "expired" : "pending",
      sent ? now : null,
      row.user_id,
      row.step,
      token,
    )
    .run();
}

/**
 * Delete applications whose promised date has passed, keeping the sign-in account
 * so the person can apply again. The first write rechecks every condition and
 * marks the row; each later write in the same transaction depends on that mark.
 */
export async function deleteUnfinishedApplications(
  db: Env["DB"],
  now = Date.now(),
  limit = 100,
) {
  const due = `r.step IN ('draft', 'submitted') AND r.status IN ('sent', 'expired')
    AND r.finish_by < ? AND CASE r.step ${unchanged} END`;
  const values = [vancouverDate(now), ...unchangedSince(now, deletionDays)];
  const { results } = await db
    .prepare(
      `SELECT r.user_id, r.step FROM application_reminder r WHERE ${due}
      ORDER BY r.finish_by, r.user_id LIMIT ?`,
    )
    .bind(...values, limit)
    .all<{ user_id: string; step: UnfinishedStep }>();
  let deleted = 0;
  for (const { user_id, step } of results) {
    const token = crypto.randomUUID();
    const marked =
      "EXISTS (SELECT 1 FROM application_reminder WHERE lease_token = ?)";
    const remove = (table: string, column = "user_id") =>
      db
        .prepare(`DELETE FROM ${table} WHERE ${column} = ? AND ${marked}`)
        .bind(user_id, token);
    const [mark] = await db.batch([
      db
        .prepare(
          `UPDATE application_reminder AS r SET status = 'sending', lease_token = ?
          WHERE r.user_id = ? AND r.step = ? AND ${due}`,
        )
        .bind(token, user_id, step, ...values),
      ...(step === "submitted"
        ? [
            remove("medic_certification_notification"),
            remove("volunteer_status"),
            remove("profile"),
            // Set from the answers when the form was sent.
            db
              .prepare(
                `UPDATE user SET name = '', updated_at = ? WHERE id = ? AND ${marked}`,
              )
              .bind(now, user_id, token),
          ]
        : []),
      // As in a discard, a new generation removes the draft (by trigger) and stops
      // an old tab or another device from bringing the answers back.
      db
        .prepare(
          `INSERT INTO application_draft_generation (user_id, generation) SELECT ?, ? WHERE ${marked}
          ON CONFLICT(user_id) DO UPDATE SET generation = excluded.generation`,
        )
        .bind(user_id, crypto.randomUUID(), token),
      db
        .prepare(
          `INSERT INTO application_reminder (user_id, step, waiting_since, created_at)
          SELECT ?, 'deleted', ?, ? WHERE ${marked}
          ON CONFLICT(user_id, step) DO UPDATE SET waiting_since = excluded.waiting_since,
            created_at = excluded.created_at, status = 'pending', attempted_at = NULL,
            lease_token = NULL, lease_until = NULL`,
        )
        .bind(user_id, now, now, token),
      db
        .prepare(
          "DELETE FROM application_reminder WHERE user_id = ? AND lease_token = ?",
        )
        .bind(user_id, token),
    ]);
    deleted += mark.meta.changes;
  }
  // A reminder's record only matters while the application is still unfinished.
  await db
    .prepare(
      `DELETE FROM application_reminder WHERE status <> 'sending' AND (
        (step = 'draft' AND NOT EXISTS (SELECT 1 FROM application_draft d WHERE d.user_id = application_reminder.user_id))
        OR (step = 'submitted' AND NOT EXISTS (SELECT 1 FROM profile p WHERE p.user_id = application_reminder.user_id AND p.naloxone_completed_at IS NULL)))`,
    )
    .run();
  return deleted;
}
