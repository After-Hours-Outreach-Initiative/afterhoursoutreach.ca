import { z } from "zod";
import { patrolEnd } from "../../data/event-time";
import { RequestError } from "../http";
import {
  permissionValues,
  requireOrganizer,
  writePermission,
  type Actor,
} from "./access";
import { databaseWriteError } from "./errors";

// `volunteer_status.patrol_approved` is the stored "no longer new" flag. It is
// set when a volunteer's first patrol ends, with the volunteer as its own
// `approved_by`. An organizer sets it for an OG: someone involved before
// joining the site, so never new. `signup.patrol_approved_at` marks the patrol
// that ended someone's new status, so its roster keeps showing them as new.

/** Stop counting volunteers as new once their first patrol has ended. Runs from
 * the minute cron and when organizers load waiting changes. */
export async function finishFirstPatrols(
  db: Env["DB"],
  now = Date.now(),
  userId: string | null = null,
) {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.user_id AS userId, e.starts_at AS startsAt, e.end_time AS endTime
      FROM signup s
      JOIN event e ON e.id = s.event_id
      JOIN volunteer_status v ON v.user_id = s.user_id
      JOIN user u ON u.id = s.user_id
      WHERE v.patrol_approved = 0 AND s.status = 'confirmed'
        AND s.user_id = coalesce(?, s.user_id)
        AND e.cancelled_at IS NULL AND e.starts_at <= ?
        AND (v.registration_approved = 1 OR u.role = 'organizer')
      ORDER BY e.starts_at, s.id`,
    )
    .bind(userId, now)
    .all<{
      id: string;
      userId: string;
      startsAt: number;
      endTime: string;
    }>();
  const finished = new Map<string, string>();
  for (const row of results) {
    if (patrolEnd(row) <= now && !finished.has(row.userId))
      finished.set(row.userId, row.id);
  }
  for (const [userId, signupId] of finished)
    await db.batch([
      db
        .prepare(
          `UPDATE volunteer_status SET patrol_approved = 1, approved_by = user_id,
            approved_at = ?, updated_at = max(updated_at + 1, ?)
          WHERE user_id = ? AND patrol_approved = 0
            AND EXISTS (SELECT 1 FROM signup WHERE id = ? AND status = 'confirmed')`,
        )
        .bind(now, now, userId, signupId),
      db
        .prepare(
          `UPDATE signup SET patrol_approved_by = NULL, patrol_approved_at = ?
          WHERE id = ? AND changes() = 1`,
        )
        .bind(now, signupId),
    ]);
  return finished.size;
}

export const ogVolunteerSchema = z.strictObject({
  userId: z.string().min(1).max(200),
  version: z.number().int().nonnegative(),
  og: z.boolean(),
});

/** Mark someone as an OG, or undo that. Undoing returns them to the automatic
 * rule, so it only makes them new until their first patrol ends. */
export async function setOgVolunteer(
  db: Env["DB"],
  actor: Actor,
  input: unknown,
) {
  requireOrganizer(actor);
  const parsed = ogVolunteerSchema.safeParse(input);
  if (!parsed.success) throw new RequestError(400, "Choose a volunteer.");
  const { userId, version, og } = parsed.data;
  const operation = crypto.randomUUID();
  const now = Math.max(Date.now(), version + 1);
  try {
    const [saved] = await db.batch([
      db
        .prepare(
          `UPDATE volunteer_status SET patrol_approved = ?, approved_by = ?,
            approved_at = ?, updated_at = ?
          WHERE user_id = ? AND updated_at = ? AND registration_approved = 1
            AND ${og ? "(patrol_approved = 0 OR approved_by = user_id)" : "patrol_approved = 1 AND approved_by IS NOT user_id"}
            AND EXISTS (SELECT 1 FROM user WHERE id = ? AND deleted_at IS NULL)
            AND ${writePermission(true)}`,
        )
        .bind(
          Number(og),
          og ? actor.id : null,
          og ? now : null,
          now,
          userId,
          version,
          userId,
          ...permissionValues(actor),
        ),
      db
        .prepare(
          `INSERT INTO audit_log (id, actor_id, subject_id, action, changed_fields, created_at)
          SELECT ?, ?, ?, 'approval_changed', '["patrolApproved"]', ? WHERE changes() = 1`,
        )
        .bind(operation, actor.id, userId, now),
      // An OG was not new on their first patrol either.
      db
        .prepare(
          `UPDATE signup SET patrol_approved_by = NULL, patrol_approved_at = NULL
          WHERE user_id = ? AND patrol_approved_at IS NOT NULL
            AND EXISTS (SELECT 1 FROM audit_log WHERE id = ?)`,
        )
        .bind(userId, operation),
    ]);
    if (!saved.meta.changes)
      throw new RequestError(
        409,
        "This volunteer's status changed. Reload before saving.",
      );
    if (!og) await finishFirstPatrols(db, Date.now(), userId);
    return {
      operation,
      message: og ? "Marked as an OG volunteer." : "OG volunteer mark removed.",
    };
  } catch (error) {
    return databaseWriteError(error);
  }
}
