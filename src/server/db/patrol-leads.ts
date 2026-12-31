import { patrolLeadOpen } from "../../data/patrol-lead";
import { kitCountsOpen } from "../../data/kit-counts";
import type { AttendeeCategory } from "../../data/event-roster";
import { RequestError } from "../http";
import {
  permissionValues,
  requireOrganizer,
  requireVolunteer,
  writePermission,
  type Actor,
} from "./access";
import {
  personDisplayNameSql,
  signupCategorySql,
  signupMedicMarkSql,
} from "./sql";

/** The chosen lead still counts only while registered, active and a team lead.
 * Expects a trusted alias for the event row. */
export const activeLeadSql = (event = "e") => `EXISTS (
  SELECT 1 FROM signup lead_signup
  JOIN user lead_user ON lead_user.id = lead_signup.user_id
  JOIN volunteer_status lead_status ON lead_status.user_id = lead_user.id
  WHERE lead_signup.event_id = ${event}.id AND lead_signup.user_id = ${event}.team_lead_id
    AND lead_signup.status = 'confirmed' AND lead_user.team_lead = 1
    AND lead_user.deleted_at IS NULL AND lead_status.active = 1
    AND lead_status.registration_approved = 1
)`;

const notDeletedSql = (event: string) => `NOT EXISTS(
    SELECT 1 FROM event_audit WHERE event_id=${event}.id AND action='deleted')
  AND NOT EXISTS(
    SELECT 1 FROM patrol_series_audit WHERE series_id=${event}.series_id AND action='deleted')`;

/** Directors, or the person leading this patrol. Rechecked inside each write. */
export const patrolPermission = (actor: Actor, event: string) =>
  actor.role === "organizer"
    ? writePermission(true)
    : `(${writePermission()} AND ${event}.team_lead_id = ? AND ${activeLeadSql(event)})`;
export const patrolPermissionValues = (actor: Actor) => [
  ...permissionValues(actor),
  ...(actor.role === "organizer" ? [] : [actor.id]),
];

interface LedPatrol {
  id: string;
  startsAt: number;
  endTime: string;
  cancelledAt: number | null;
}

/** Refuse early with a clear reason. A team lead only acts on the patrol they
 * lead, while it is open to them; directors are not limited by that window. */
export async function requirePatrolLead(
  db: Env["DB"],
  actor: Actor,
  event: LedPatrol,
) {
  if (actor.role === "organizer") {
    requireOrganizer(actor);
    return;
  }
  requireVolunteer(actor);
  const leading = await db
    .prepare(
      `SELECT 1 FROM event e WHERE e.id = ? AND ${patrolPermission(actor, "e")}`,
    )
    .bind(event.id, ...patrolPermissionValues(actor))
    .first();
  if (!leading)
    throw new RequestError(403, "Only this patrol's team lead can do this.");
  if (!event.cancelledAt && !patrolLeadOpen(event))
    throw new RequestError(
      403,
      "Team leads can do this from 12 hours before the patrol until a day after it ends.",
    );
}

/** Choose who leads a patrol, or nobody. They must be a registered team lead. */
export async function setPatrolLead(
  db: Env["DB"],
  actor: Actor,
  eventId: string,
  userId: string | null,
) {
  requireOrganizer(actor);
  const operation = crypto.randomUUID();
  const [saved] = await db.batch([
    db
      .prepare(
        `UPDATE event SET team_lead_id = ?1 WHERE id = ?2 AND cancelled_at IS NULL
          AND team_lead_id IS NOT ?1 AND ${notDeletedSql("event")}
          AND (?1 IS NULL OR EXISTS (
            SELECT 1 FROM signup s JOIN user u ON u.id = s.user_id
            JOIN volunteer_status v ON v.user_id = u.id
            WHERE s.event_id = event.id AND s.user_id = ?1 AND s.status = 'confirmed'
              AND u.team_lead = 1 AND u.deleted_at IS NULL
              AND v.active = 1 AND v.registration_approved = 1))
          AND ${writePermission(true)}`,
      )
      .bind(userId, eventId, ...permissionValues(actor)),
    db
      .prepare(
        `INSERT INTO event_audit (id, event_id, actor_id, action, changed_fields, created_at)
        SELECT ?, ?, ?, 'team_lead_changed', '["teamLead"]', ? WHERE changes() = 1`,
      )
      .bind(operation, eventId, actor.id, Date.now()),
  ]);
  if (!saved.meta.changes) {
    const current = await db
      .prepare("SELECT team_lead_id AS lead FROM event WHERE id = ?")
      .bind(eventId)
      .first<{ lead: string | null }>();
    if (!current || current.lead !== userId)
      throw new RequestError(
        409,
        "This patrol or its registrations changed. Refresh and choose again.",
      );
  }
  return { operation, message: "Team lead saved." };
}

const patrolForSignup = (db: Env["DB"], signupId: string) =>
  db
    .prepare(
      `SELECT e.id, e.starts_at AS startsAt, e.end_time AS endTime, e.cancelled_at AS cancelledAt
      FROM signup s JOIN event e ON e.id = s.event_id
      WHERE s.id = ? AND s.status = 'confirmed' AND ${notDeletedSql("e")}`,
    )
    .bind(signupId)
    .first<LedPatrol>();

/** Record whether someone came. A record only: it changes neither their
 * registration nor their new volunteer status. */
export async function markAttendance(
  db: Env["DB"],
  actor: Actor,
  signupId: string,
  attended: boolean | null,
) {
  const event = await patrolForSignup(db, signupId);
  if (!event) throw new RequestError(404, "Registration not found.");
  await requirePatrolLead(db, actor, event);
  if (event.cancelledAt)
    throw new RequestError(409, "This patrol was cancelled.");
  if (!kitCountsOpen(event.startsAt))
    throw new RequestError(
      409,
      "Take attendance from 12 hours before the patrol starts.",
    );
  const value = attended === null ? null : Number(attended);
  const operation = crypto.randomUUID();
  const [saved] = await db.batch([
    db
      .prepare(
        `UPDATE signup SET attended = ? WHERE id = ? AND status = 'confirmed'
          AND attended IS NOT ?
          AND EXISTS (SELECT 1 FROM event e WHERE e.id = signup.event_id
            AND e.starts_at = ? AND e.end_time = ? AND e.cancelled_at IS NULL
            AND ${notDeletedSql("e")} AND ${patrolPermission(actor, "e")})`,
      )
      .bind(
        value,
        signupId,
        value,
        event.startsAt,
        event.endTime,
        ...patrolPermissionValues(actor),
      ),
    db
      .prepare(
        `INSERT INTO event_audit (id, event_id, actor_id, action, changed_fields, created_at)
        SELECT ?, ?, ?, 'attendance_recorded', '["attended"]', ? WHERE changes() = 1`,
      )
      .bind(operation, event.id, actor.id, Date.now()),
  ]);
  if (!saved.meta.changes) {
    const current = await db
      .prepare(
        "SELECT attended FROM signup WHERE id = ? AND status = 'confirmed'",
      )
      .bind(signupId)
      .first<{ attended: number | null }>();
    if (!current || current.attended !== value)
      throw new RequestError(
        409,
        "This patrol changed. Refresh and try again.",
      );
  }
  return { operation, message: "Attendance saved." };
}

export interface LeadRosterRow {
  id: string;
  eventId: string;
  /** Only account registrations have an emergency contact on file. */
  hasAccount: number;
  name: string;
  category: AttendeeCategory;
  medicMark: number;
  teamLead: number;
  leading: number;
  attended: number | null;
}

/** Registrations on the patrols this person is leading right now. Never returns
 * account IDs or profile answers. */
export async function listLeadRosters(
  db: Env["DB"],
  actor: Actor,
  events: (Omit<LedPatrol, "endTime"> & {
    endTime?: string;
    leading: number;
  })[],
) {
  requireVolunteer(actor);
  const ids = events
    .filter((event) => event.leading && patrolLeadOpen(event))
    .map(({ id }) => id);
  if (!ids.length) return [];
  const { results } = await db
    .prepare(
      `SELECT s.id, s.event_id AS eventId, s.user_id IS NOT NULL AS hasAccount,
        CASE WHEN s.user_id IS NULL THEN ${personDisplayNameSql({ legacyName: "s.manual_name" })}
          ELSE coalesce(nullif(${personDisplayNameSql({
            firstName: "p.first_name",
            lastName: "p.last_name",
            preferredName: "p.preferred_name",
            legacyName: "u.name",
          })}, ''), 'Outreach Volunteer') END AS name,
        ${signupCategorySql()} AS category, ${signupMedicMarkSql()} AS medicMark,
        coalesce(u.team_lead, 0) AS teamLead,
        coalesce(s.user_id = e.team_lead_id, 0) AS leading, s.attended
      FROM signup s JOIN event e ON e.id = s.event_id
      LEFT JOIN user u ON u.id = s.user_id LEFT JOIN profile p ON p.user_id = s.user_id
      WHERE s.status = 'confirmed' AND e.id IN (SELECT value FROM json_each(?))
        AND e.team_lead_id = ? AND ${activeLeadSql("e")}
      ORDER BY s.event_id, s.created_at, s.id`,
    )
    .bind(JSON.stringify(ids), actor.id)
    .all<LeadRosterRow>();
  return results;
}

export interface EmergencyContact {
  volunteer: string;
  name: string;
  phone: string;
  relationship: string;
}

/** One person's emergency contact, for the lead of their patrol. Logged before
 * it is read, in the same transaction; failed logging means no disclosure. */
export async function viewEmergencyContact(
  db: Env["DB"],
  actor: Actor,
  signupId: string,
): Promise<EmergencyContact> {
  const event = await patrolForSignup(db, signupId);
  if (!event) throw new RequestError(404, "Registration not found.");
  await requirePatrolLead(db, actor, event);
  if (event.cancelledAt)
    throw new RequestError(409, "This patrol was cancelled.");
  const viewId = crypto.randomUUID();
  const [logged, contact] = await db.batch([
    db
      .prepare(
        `INSERT INTO audit_log (id, actor_id, subject_id, action, created_at)
        SELECT ?, ?, s.user_id, 'emergency_contact_viewed', ?
        FROM signup s JOIN event e ON e.id = s.event_id
        JOIN user u ON u.id = s.user_id AND u.deleted_at IS NULL
        JOIN profile p ON p.user_id = s.user_id
        WHERE s.id = ? AND s.status = 'confirmed' AND e.cancelled_at IS NULL
          AND e.starts_at = ? AND e.end_time = ? AND ${patrolPermission(actor, "e")}`,
      )
      .bind(
        viewId,
        actor.id,
        Date.now(),
        signupId,
        event.startsAt,
        event.endTime,
        ...patrolPermissionValues(actor),
      ),
    db
      .prepare(
        `SELECT ${personDisplayNameSql({
          firstName: "p.first_name",
          lastName: "p.last_name",
          preferredName: "p.preferred_name",
          legacyName: "u.name",
        })} AS volunteer, p.emergency_contact_name AS name,
          p.emergency_contact_phone AS phone,
          p.emergency_contact_relationship AS relationship
        FROM audit_log a JOIN user u ON u.id = a.subject_id
        JOIN profile p ON p.user_id = u.id WHERE a.id = ?`,
      )
      .bind(viewId),
  ]);
  const row = contact.results[0] as EmergencyContact | undefined;
  if (!logged.meta.changes || !row)
    throw new RequestError(404, "No emergency contact is available.");
  return row;
}
