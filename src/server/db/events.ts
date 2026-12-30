import { assertOrientationKept } from "./orientation-check";
import { z } from "zod";
import {
  eventCancelledEmail,
  eventChangedEmail,
  registrationAddedEmail,
  registrationChangedEmail,
  type EmailContent,
} from "../../data/email-templates";
import { emailsEventChange } from "../../data/event-change-emails";
import {
  kitCountError,
  kitCountsOpen,
  type KitCounts,
} from "../../data/kit-counts";
import type { AttendeeCategory } from "../../data/event-roster";
import type { Actor } from "./access";
import {
  requireOrganizer,
  requireVolunteer,
  canViewEvents,
  writePermission,
  permissionValues,
} from "./access";
import { RequestError } from "../http";
import {
  approvedMedicSql,
  applicationReadyForReviewSql,
  attendeeCategorySql,
  includesOrientationSql,
  medicMarkSql,
  nowMsSql,
  personDisplayNameSql,
  profileDisplayNameSql,
  profileFullNameSql,
  signupCategorySql,
  signupMedicMarkSql,
  signupMedicSql,
  signupNewVolunteerSql,
} from "./sql";
import {
  availableSignupSpots,
  orientationCapacityMessage,
  overLimitsMessage,
  validOrientationCapacity,
} from "./policy";
import { databaseErrorMessage, databaseWriteError } from "./errors";
import {
  eventSettingFields,
  eventSettingInputFields,
  withEventSettings,
} from "./event-settings";
import type { EventLimits } from "../../data/event-limits";
import { signupDeadline } from "../../data/event-unregistration";
import {
  defaultEndTime,
  patrolEnd,
  vancouverInput,
  vancouverInstant,
} from "../../data/event-time";
import {
  ensurePatrolOccurrences,
  recurringSignupWindowSql,
  restorableEventSql,
  separateEditSql,
} from "./patrol-series";

export {
  patrolSeriesSchema,
  patrolSeriesRequestSchema,
  savePatrolSeries,
  listPatrolSeries,
  findPatrolSeries,
  ensurePatrolOccurrences,
  restorePatrolOccurrence,
  patrolOccurrenceId,
  patrolTemplateSchema,
  patrolTemplateRequestSchema,
  listPatrolTemplates,
  patrolTemplateFor,
  updatePatrolSeriesFrom,
  stopPatrolSeries,
  deletePatrolSeries,
  type PatrolSeriesRow,
  type SeriesScope,
} from "./patrol-series";

const eventFieldsSchema = z.strictObject({
  // Accept old clients during rollout; includesOrientation is the public model.
  type: z.enum(["patrol", "orientation"]).optional(),
  includesOrientation: z.boolean().optional(),
  startsAt: z.iso.datetime({ offset: true }),
  title: z.string().trim().max(100).optional(),
  endTime: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
    .optional(),
  meetingPoint: z.string().trim().min(1).max(500),
  meetingPointUrl: z.union([
    z.literal(""),
    z
      .url()
      .max(2048)
      .refine((value) => new URL(value).protocol === "https:"),
  ]),
  spots: z.number().int().min(1).max(100),
  ...eventSettingFields,
  open: z.boolean(),
  hidden: z.boolean(),
});
export const eventRequestSchema = eventFieldsSchema.extend(
  eventSettingInputFields,
);
const eventValuesSchema = eventFieldsSchema
  .refine(
    (value) =>
      value.includesOrientation !== undefined || value.type !== undefined,
  )
  .transform(({ type, ...value }) => ({
    ...value,
    includesOrientation: value.includesOrientation ?? type === "orientation",
  }));
export const eventSchema = eventValuesSchema.refine(validOrientationCapacity, {
  message: orientationCapacityMessage,
  path: ["spots"],
});
export const bulkEventSchema = z.strictObject({
  selection: z
    .array(
      z.strictObject({
        id: z.string().min(1).max(200),
        version: z.number().int().nonnegative(),
      }),
    )
    .min(1)
    .max(100)
    .refine((rows) => new Set(rows.map((row) => row.id)).size === rows.length),
  changes: eventFieldsSchema
    .pick({
      meetingPoint: true,
      meetingPointUrl: true,
      spots: true,
      minMedicSpots: true,
      minNewVolunteerSpots: true,
      maxNewVolunteers: true,
      unregisterMinutes: true,
      includesOrientation: true,
      open: true,
      hidden: true,
    })
    .partial()
    .extend({
      ...eventSettingInputFields,
      // Vancouver wall time applied to each event's own date.
      startTime: z
        .string()
        .regex(/^([01]\d|2[0-3]):[0-5]\d$/)
        .optional(),
    })
    .refine((changes) =>
      Object.values(changes).some((value) => value !== undefined),
    ),
});
export interface EventRow extends EventLimits {
  /** Organizer views only. */
  kitsStart?: number | null;
  kitsLeft?: number | null;
  endTime?: string;
  title?: string;
  id: string;
  type: "patrol" | "orientation";
  includesOrientation: number;
  seriesId: string | null;
  occurrenceDate: string | null;
  inSignupWindow: number;
  startsAt: number;
  unregisterMinutes: number;
  meetingPoint: string;
  meetingPointUrl: string | null;
  spots: number;
  open: number;
  hidden: number;
  cancelledAt: number | null;
  updatedAt: number;
  confirmed: number;
  newVolunteerConfirmed: number;
  medicConfirmed: number;
  medicEligible: number;
  availableSpots: number;
  // This and later nominal occurrences, including bookings outside the page/window.
  futureConfirmed: number;
  futureEditableConfirmed: number;
  // Every upcoming occurrence in the series.
  seriesConfirmed: number;
  /** The series' repeat interval at this date; null for one-off events. */
  intervalWeeks: number | null;
  /** Organizer views only: edited on its own, so series edits skip it. */
  edited: number;
  /** Organizer views only: a cancelled series date that can be restored. */
  restorable: number;
  signedUp: number;
}
export interface RosterRow {
  signupVersion: number;
  id: string;
  eventId: string;
  userId: string | null;
  name: string;
  fullName: string;
  registeredAt: number;
  addedById: string | null;
  addedByName: string | null;
  patrolApproved: number;
  patrolApprovedById: string | null;
  patrolApprovedByName: string | null;
  patrolApprovedAt: number | null;
  statusVersion: number;
  category: AttendeeCategory;
  // Display-only marker; category and approvedMedicSql still govern capacity.
  medicMark: number;
}
export interface PublicRosterRow {
  eventId: string;
  name: string;
  category: AttendeeCategory;
  medicMark: number;
}
export interface PublicRoster {
  people: PublicRosterRow[];
  // Opaque membership digest catches swaps even when abbreviated names match.
  version: string;
}
const eventColumns = `
  e.id, CASE WHEN ${includesOrientationSql()} THEN 'orientation' ELSE 'patrol' END AS type,
  ${includesOrientationSql()} AS includesOrientation, e.starts_at AS startsAt,
  e.series_id AS seriesId, e.occurrence_date AS occurrenceDate,
  ${recurringSignupWindowSql()} AS inSignupWindow,
  e.title AS title,   e.end_time AS endTime,   e.meeting_point AS meetingPoint, e.meeting_point_url AS meetingPointUrl,
  e.spots, e.min_medic_spots AS minMedicSpots,
  e.min_new_volunteer_spots AS minNewVolunteerSpots,
  e.max_new_volunteers AS maxNewVolunteers,
  e.unregister_minutes AS unregisterMinutes, e.open, e.hidden,
  e.cancelled_at AS cancelledAt, e.updated_at AS updatedAt`;
const confirmedSignupsSql = `(SELECT count(*) FROM signup
  WHERE event_id = e.id AND status = 'confirmed')`;
const rosterNameSql = `CASE WHEN s.user_id IS NULL THEN ${personDisplayNameSql({ legacyName: "s.manual_name" })}
  ELSE coalesce(nullif(${profileDisplayNameSql}, ''), 'Outreach Volunteer') END`;

export const manualSignupSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  medic: z.boolean(),
  newVolunteer: z.boolean(),
});

export const addVolunteersSchema = z
  .array(
    z.union([
      z.strictObject({ userId: z.string().min(1).max(200) }),
      manualSignupSchema.extend({ name: z.string().trim().max(200) }),
    ]),
  )
  .max(100)
  .transform((rows) => rows.filter((row) => "userId" in row || row.name))
  .refine((rows) => rows.length > 0, "Choose a volunteer or enter a name.")
  .refine((rows) => {
    const ids = rows.flatMap((row) => ("userId" in row ? [row.userId] : []));
    return new Set(ids).size === ids.length;
  }, "Each volunteer can only be added once.");

export interface SignupCandidate {
  developerLabel?: number;
  id: string;
  name: string;
  role: "volunteer" | "organizer";
  category: AttendeeCategory;
  medicMark: number;
}

// Shared by organizer search and the atomic batch guard. Account roles always
// come from the account, not from event-local manual role inputs.
// Existing bookings exclude only the same event, never another orientation.
const signupCandidateSql = `u.deleted_at IS NULL AND u.email_verified = 1
  AND v.active = 1 AND (v.registration_approved = 1 OR u.role = 'organizer')
  AND (u.role = 'organizer' OR v.patrol_approved = 1 OR ${applicationReadyForReviewSql})
  AND (${includesOrientationSql()} OR v.patrol_approved = 1)
  AND NOT EXISTS(SELECT 1 FROM signup booked
    WHERE booked.event_id = e.id AND booked.user_id = u.id AND booked.status = 'confirmed')`;

/** Organizer-only autocomplete: names and roster presentation, never profiles. */
export async function searchSignupCandidates(
  db: Env["DB"],
  actor: Actor,
  eventId: string,
  search: string,
  exclude: string[] = [],
) {
  requireOrganizer(actor);
  if (!search.trim()) return [];
  const rows = await db
    .prepare(
      `SELECT u.id, u.role, u.developer_label AS developerLabel, ${profileDisplayNameSql} AS name,
    ${attendeeCategorySql("u.id")} AS category, ${medicMarkSql("u.id")} AS medicMark
    FROM user u JOIN profile p ON p.user_id = u.id
    JOIN volunteer_status v ON v.user_id = u.id JOIN event e ON e.id = ?
    WHERE ${signupCandidateSql} AND ${writePermission(true)}
      AND e.cancelled_at IS NULL
      AND NOT EXISTS(SELECT 1 FROM event_audit a WHERE a.event_id = e.id AND a.action = 'deleted')
      AND NOT EXISTS(SELECT 1 FROM patrol_series_audit a WHERE a.series_id = e.series_id AND a.action = 'deleted')
      AND u.id NOT IN (SELECT value FROM json_each(?))
      AND instr(lower(${profileDisplayNameSql} || ' ' || ${profileFullNameSql}), lower(?)) > 0
    ORDER BY name COLLATE NOCASE, u.id LIMIT 10`,
    )
    .bind(
      eventId,
      ...permissionValues(actor),
      JSON.stringify(exclude.slice(0, 100)),
      search.trim().slice(0, 100),
    )
    .all<SignupCandidate>();
  return rows.results;
}

const staleVolunteersMessage =
  "A selected volunteer is already registered or is no longer eligible for this event. Remove them or search again. No volunteers were added.";

/** Refuse people who don't fit an upcoming event, so the organizer is asked first. */
async function requireWithinLimits(
  db: Env["DB"],
  actor: Actor,
  event: EventRow,
  people: { userId?: string | null; medic?: boolean; newVolunteer?: boolean }[],
  // The database refused the places after these checks passed.
  refused = false,
) {
  if (event.cancelledAt || event.startsAt <= Date.now()) return;
  const counts = (table: string) => `(SELECT json_object('total', count(*),
    'medics', coalesce(sum(${signupMedicSql("s")}), 0),
    'newVolunteers', coalesce(sum(${signupNewVolunteerSql("s")}), 0)) FROM ${table} s)`;
  const row = await db
    .prepare(
      `WITH booked AS (SELECT user_id, manual_medic, manual_new FROM signup
        WHERE event_id = ? AND status = 'confirmed'),
      added AS (SELECT json_extract(value, '$.userId') AS user_id,
        coalesce(json_extract(value, '$.medic'), 0) AS manual_medic,
        coalesce(json_extract(value, '$.newVolunteer'), 0) AS manual_new FROM json_each(?))
      SELECT ${counts("booked")} AS booked, ${counts("added")} AS added
      WHERE ${writePermission(true)}`,
    )
    .bind(event.id, JSON.stringify(people), ...permissionValues(actor))
    .first<{ booked: string; added: string }>();
  if (!row) throw new RequestError(403, "Your sign-in changed. Sign in again.");
  const message =
    overLimitsMessage(event, JSON.parse(row.booked), JSON.parse(row.added)) ??
    // Only a waiting edit's lower places can still refuse them.
    (refused
      ? "A change waiting to be made to this patrol doesn't leave room for this."
      : null);
  if (message) throw new RequestError(409, message, { overLimits: true });
}

const placesRefused = (error: unknown) =>
  !(error instanceof RequestError) &&
  ["event_full", "signup_places_reserved", "orientation_places_full"].some(
    (value) => databaseErrorMessage(error).includes(value),
  );

/** One INSERT and one audit in a transaction: no partially added staged lists. */
export async function addEventVolunteers(
  db: Env["DB"],
  actor: Actor,
  eventId: string,
  input: unknown,
  notify = false,
  overLimits = false,
) {
  requireOrganizer(actor);
  const parsed = addVolunteersSchema.safeParse(input);
  if (!parsed.success)
    throw new RequestError(
      400,
      parsed.error.issues.find((issue) => issue.code === "custom")?.message ??
        "Choose up to 100 volunteers with names of at most 200 characters and valid roles.",
    );
  await ensurePatrolOccurrences(db);
  const event = await findEvent(db, eventId);
  if (
    parsed.data.some((row) => !("userId" in row) && row.newVolunteer) &&
    !event.includesOrientation
  )
    throw new RequestError(
      409,
      "New volunteers need an event with orientation.",
    );
  const rows = parsed.data.map((row) => ({ id: crypto.randomUUID(), ...row }));
  const email = notify ? registrationAddedEmail(event) : null;
  const registered = rows.flatMap((row) =>
    "userId" in row ? [row.userId] : [],
  );
  // Refuse a stale choice before asking about places. An emailed addition waits
  // for undo, and is checked up to its first write when it is requested.
  if (registered.length && event.startsAt > Date.now()) {
    const eligible = await db
      .prepare(
        `SELECT count(*) AS eligible FROM user u JOIN profile p ON p.user_id = u.id
          JOIN volunteer_status v ON v.user_id = u.id JOIN event e ON e.id = ?
          WHERE u.id IN (SELECT value FROM json_each(?)) AND ${signupCandidateSql}`,
      )
      .bind(eventId, JSON.stringify(registered))
      .first<number>("eligible");
    if (eligible !== registered.length)
      throw new RequestError(409, staleVolunteersMessage);
  }
  if (!overLimits) await requireWithinLimits(db, actor, event, rows);
  const operation = crypto.randomUUID();
  const now = Date.now();
  try {
    const results = await db.batch([
      db
        .prepare(`SELECT ${writePermission(true)} AS allowed`)
        .bind(...permissionValues(actor)),
      db
        .prepare(
          `INSERT INTO signup (id, event_id, user_id, added_by, manual_name, manual_medic, manual_new, over_limits, created_at, updated_at)
        SELECT json_extract(j.value, '$.id'), ?, json_extract(j.value, '$.userId'), ?,
          json_extract(j.value, '$.name'), coalesce(json_extract(j.value, '$.medic'), 0),
          coalesce(json_extract(j.value, '$.newVolunteer'), 0), ?, ?, ?
        FROM json_each(?) j WHERE ${writePermission(true)} AND (
          SELECT count(*) FROM user u JOIN profile p ON p.user_id = u.id
          JOIN volunteer_status v ON v.user_id = u.id JOIN event e ON e.id = ?
          WHERE u.id IN (SELECT value FROM json_each(?)) AND ${signupCandidateSql}
        ) = ?`,
        )
        .bind(
          eventId,
          actor.id,
          Number(overLimits),
          now,
          now,
          JSON.stringify(rows),
          ...permissionValues(actor),
          eventId,
          JSON.stringify(registered),
          registered.length,
        ),
      db
        .prepare(
          `INSERT INTO event_audit (id, event_id, actor_id, action, changed_fields, created_at)
        SELECT ?, ?, ?, 'signup_manually_added', '["volunteers"]', ? WHERE changes() = ?`,
        )
        .bind(operation, eventId, actor.id, now, rows.length),
      // The operation and new signup IDs scope this to the committed additions.
      ...(email && registered.length
        ? [
            db
              .prepare(
                `INSERT INTO event_notification (id, operation_id, user_id, subject, body, created_at, delivery_to)
          SELECT lower(hex(randomblob(16))), ?, s.user_id, ?, ?, ?, u.email
          FROM signup s JOIN user u ON u.id=s.user_id AND u.email_verified=1
          JOIN event e ON e.id=s.event_id
          WHERE s.id IN (SELECT value FROM json_each(?)) AND s.status='confirmed'
            AND e.id=? AND e.starts_at > ${nowMsSql} AND e.cancelled_at IS NULL
            AND EXISTS(SELECT 1 FROM event_audit WHERE id=?)`,
              )
              .bind(
                operation,
                email.subject,
                email.text,
                now,
                JSON.stringify(rows.map((row) => row.id)),
                eventId,
                operation,
              ),
          ]
        : []),
    ]);
    if (!(results[0].results[0] as { allowed: number })?.allowed)
      throw new RequestError(403, "Your sign-in changed. Sign in again.");
    if (!results[1].meta.changes)
      throw new RequestError(409, staleVolunteersMessage);
    return {
      operation,
      message:
        rows.length === 1
          ? "Volunteer added."
          : `${rows.length} volunteers added.`,
    };
  } catch (error) {
    // Read after rollback: earlier staged rows must not count as registered.
    if (placesRefused(error))
      await requireWithinLimits(
        db,
        actor,
        await findEvent(db, eventId),
        rows,
        true,
      );
    return databaseWriteError(error);
  }
}

/** Only starts within the last Vancouver calendar day can still be running.
 * Resolve wall times with the same timezone rules as the editor, before the
 * separate current/history limits. Signup eligibility still uses starts_at.
 */
async function runningPatrolIds(db: Env["DB"], now: number) {
  const { results } = await db
    .prepare(
      "SELECT id, starts_at AS startsAt, end_time AS endTime FROM event WHERE starts_at BETWEEN ? AND ? AND cancelled_at IS NULL",
    )
    .bind(now - 25 * 60 * 60 * 1000, now)
    .all<{ id: string; startsAt: number; endTime: string }>();
  return JSON.stringify(
    results.filter((e) => patrolEnd(e) > now).map((e) => e.id),
  );
}

/** Anonymous homepage summary: no locations, rosters, IDs or viewer state. */
export async function listUpcomingPublicEvents(db: Env["DB"]) {
  await ensurePatrolOccurrences(db);
  const now = Date.now();
  const running = await runningPatrolIds(db, now);
  const rows = await db
    .prepare(
      `SELECT e.starts_at AS startsAt, e.end_time AS endTime, e.spots, ${confirmedSignupsSql} AS confirmed
      FROM event e
      WHERE ((e.starts_at > ? AND ${recurringSignupWindowSql()}) OR e.id IN (SELECT value FROM json_each(?))) AND e.cancelled_at IS NULL
        AND e.hidden = 0 AND (e.series_id IS NOT NULL OR e.open = 1)
        AND NOT EXISTS(SELECT 1 FROM event_audit a WHERE a.event_id = e.id AND a.action = 'deleted')
        AND NOT EXISTS(SELECT 1 FROM patrol_series_audit a WHERE a.series_id = e.series_id AND a.action = 'deleted')
      ORDER BY e.starts_at ASC, e.id ASC LIMIT 2`,
    )
    .bind(now, running)
    .all<Pick<EventRow, "startsAt" | "endTime" | "spots" | "confirmed">>();
  return rows.results;
}

// Historical completion records alone do not grant patrol approval. Organizers and
// patrol-approved volunteers retain full visibility, including legacy approvals.
function volunteerEventVisibilitySql(actor: Actor | null) {
  return actor?.role === "organizer" || actor?.patrolApproved
    ? "1"
    : includesOrientationSql();
}

export async function listEvents(
  db: Env["DB"],
  actor: Actor | null,
  selectedOccurrence?: string,
  view:
    | "manage"
    | "manage-upcoming"
    | "manage-past"
    | "volunteer"
    | "past" = "manage",
) {
  if (!canViewEvents(actor)) return [];
  // Volunteer history keeps visibility rules, but not the future signup window.
  const past = view === "past" || view === "manage-past";
  if (!past) await ensurePatrolOccurrences(db);
  const organizer = Boolean(
    (view === "manage" ||
      view === "manage-upcoming" ||
      view === "manage-past") &&
    actor?.role === "organizer" &&
    actor.applicationSubmitted &&
    actor.active &&
    (!actor.twoFactorEnabled || actor.twoFactorVerified),
  );
  const futureSignups = (
    from: boolean,
  ) => `SELECT count(*) FROM signup s JOIN event future ON future.id = s.event_id
    WHERE future.series_id = e.series_id ${from ? "AND future.occurrence_date >= e.occurrence_date" : ""}
      AND future.cancelled_at IS NULL AND future.starts_at > ${nowMsSql}
      AND s.status = 'confirmed'`;
  const editableSignups = `(${futureSignups(true)} AND NOT ${separateEditSql("future")})`;
  // The interval in force at this date, from the latest template that sets one.
  const intervalSql = `coalesce((SELECT t.interval_weeks FROM patrol_series_template t
      WHERE t.series_id = e.series_id AND t.effective_date <= e.occurrence_date AND t.interval_weeks IS NOT NULL
      ORDER BY t.effective_date DESC LIMIT 1),
    (SELECT ps.interval_weeks FROM patrol_series ps WHERE ps.id = e.series_id))`;
  const now = Date.now();
  const running = await runningPatrolIds(db, now);
  const current =
    "(e.starts_at > (SELECT instant FROM clock) OR e.id IN (SELECT value FROM running))";
  const phase = past ? `NOT ${current}` : current;
  const select = `WITH clock AS (SELECT ? AS instant), running AS (SELECT value FROM json_each(?)) SELECT ${eventColumns},
    ${confirmedSignupsSql} AS confirmed,
    (SELECT count(*) FROM signup s WHERE s.event_id = e.id AND s.status = 'confirmed'
      AND ${signupNewVolunteerSql()}) AS newVolunteerConfirmed,
    (SELECT count(*) FROM signup s WHERE s.event_id = e.id AND s.status = 'confirmed'
      AND ${signupMedicSql()}) AS medicConfirmed,
    ${approvedMedicSql("?")} AS medicEligible,
    ${organizer ? `(${futureSignups(true)})` : "0"} AS futureConfirmed,
    ${
      organizer
        ? `e.kits_start AS kitsStart, e.kits_left AS kitsLeft, (SELECT count(*) FROM event_audit a JOIN patrol_activity inbox ON inbox.audit_id=a.id
          WHERE a.event_id=e.id AND inbox.organizer_id=?) AS unreadChanges,`
        : ""
    }
    ${organizer ? editableSignups : "0"} AS futureEditableConfirmed,
    ${organizer ? `(${futureSignups(false)})` : "0"} AS seriesConfirmed,
    ${intervalSql} AS intervalWeeks,
    ${organizer ? separateEditSql() : "0"} AS edited,
    ${organizer ? restorableEventSql() : "0"} AS restorable,
    EXISTS(SELECT 1 FROM signup
      WHERE event_id = e.id AND user_id = ? AND status = 'confirmed') AS signedUp
    FROM event e`;
  const notDeleted = `NOT EXISTS(SELECT 1 FROM event_audit a WHERE a.event_id = e.id AND a.action = 'deleted')
    AND NOT EXISTS(SELECT 1 FROM patrol_series_audit a WHERE a.series_id = e.series_id AND a.action = 'deleted')`;
  // A shorter cadence can push existing bookings beyond the signup window.
  // Keep them visible to their owners; signup writes still enforce that window.
  // Explicit management sections have independent limits; keep the legacy
  // combined management read available to existing callers.
  const statement = organizer
    ? db
        .prepare(
          `${select} WHERE ${notDeleted}
          AND (e.cancelled_at IS NULL${view === "manage-upcoming" ? ` OR ${restorableEventSql()}` : ""})
          ${view === "manage" ? "" : `AND ${phase}`}
        ORDER BY
          (e.id = ?) DESC,
          ${current} DESC,
          CASE WHEN ${current}
            THEN e.starts_at END ASC,
          e.starts_at DESC
        LIMIT 100`,
        )
        .bind(
          now,
          running,
          actor?.id ?? "",
          actor?.id ?? "",
          actor?.id ?? "",
          selectedOccurrence ?? "",
        )
    : db
        .prepare(
          `${select}
        WHERE ${notDeleted} AND ${phase}
          AND e.cancelled_at IS NULL
          AND ${volunteerEventVisibilitySql(actor)}
          AND (${past ? "1" : recurringSignupWindowSql()} OR e.id IN (SELECT value FROM running) OR EXISTS(
            SELECT 1 FROM signup own WHERE own.event_id = e.id AND own.user_id = ? AND own.status = 'confirmed'
          ))
          AND (e.series_id IS NULL OR e.hidden = 0)
          AND ((e.series_id IS NOT NULL AND e.hidden = 0)
            OR (e.open = 1 AND e.hidden = 0) OR EXISTS(
            SELECT 1 FROM signup
            WHERE event_id = e.id AND user_id = ? AND status = 'confirmed'
          ))
        ORDER BY e.starts_at ${past ? "DESC, e.id ASC" : "ASC"}
        LIMIT 100`,
        )
        .bind(
          now,
          running,
          actor?.id ?? "",
          actor?.id ?? "",
          actor?.id ?? "",
          actor?.id ?? "",
        );
  const rows = await statement.all<EventRow>();
  return rows.results.map((row) => ({
    ...row,
    availableSpots: availableSignupSpots(row, row.confirmed, {
      patrolApproved: actor?.patrolApproved ?? false,
    }),
  }));
}
export async function findEvent(db: Env["DB"], id: string) {
  const row = await db
    .prepare(
      `SELECT ${eventColumns} FROM event e WHERE e.id = ?
      AND NOT EXISTS(SELECT 1 FROM event_audit a WHERE a.event_id = e.id AND a.action = 'deleted')
      AND NOT EXISTS(SELECT 1 FROM patrol_series_audit a WHERE a.series_id = e.series_id AND a.action = 'deleted')`,
    )
    .bind(id)
    .first<EventRow>();
  if (!row) throw new RequestError(404, "Event not found.");
  return row;
}
function eventAudit(
  db: Env["DB"],
  operation: string,
  eventId: string,
  actorId: string,
  action: string,
  fields: string[] = [],
) {
  return db
    .prepare(
      `INSERT INTO event_audit (id, event_id, actor_id, action, changed_fields, created_at)
        SELECT ?, ?, ?, ?, ?, ?
        WHERE changes() = 1`,
    )
    .bind(
      operation,
      eventId,
      actorId,
      action,
      JSON.stringify(fields),
      Date.now(),
    );
}
export async function recordKits(
  db: Env["DB"],
  actor: Actor,
  id: string,
  counts: KitCounts,
  previous: KitCounts,
) {
  requireOrganizer(actor);
  const error = kitCountError(counts);
  if (error) throw new RequestError(400, error);
  const event = await findEvent(db, id);
  if (event.cancelledAt !== null)
    throw new RequestError(409, "This patrol was cancelled.");
  if (!kitCountsOpen(event.startsAt))
    throw new RequestError(
      409,
      "Record kits from 12 hours before the patrol starts.",
    );
  const fields = [
    ...(counts.kitsStart !== previous.kitsStart ? ["kitsStart"] : []),
    ...(counts.kitsLeft !== previous.kitsLeft ? ["kitsLeft"] : []),
  ];
  if (!fields.length) return { message: "No changes to save." };
  const operation = crypto.randomUUID();
  const [saved] = await db.batch([
    db
      .prepare(
        `UPDATE event SET kits_start=?, kits_left=? WHERE id=? AND kits_start IS ? AND kits_left IS ?
 AND starts_at=? AND cancelled_at IS NULL AND ${writePermission(true)}
 AND NOT EXISTS(SELECT 1 FROM event_audit WHERE event_id=? AND action='deleted')
 AND NOT EXISTS(SELECT 1 FROM patrol_series_audit WHERE series_id=event.series_id AND action='deleted')`,
      )
      .bind(
        counts.kitsStart,
        counts.kitsLeft,
        id,
        previous.kitsStart,
        previous.kitsLeft,
        event.startsAt,
        ...permissionValues(actor),
        id,
      ),
    eventAudit(db, operation, id, actor.id, "kits_recorded", fields),
  ]);
  if (!saved.meta.changes)
    throw new RequestError(
      409,
      "This patrol changed. Refresh and check the counts.",
    );
  return { operation, message: "Naloxone kits saved." };
}

function notifyRoster(
  db: Env["DB"],
  operation: string,
  eventId: string,
  content: EmailContent,
  notify: boolean,
) {
  return db
    .prepare(
      `INSERT INTO event_notification (id, operation_id, user_id, subject, body, created_at, delivery_to)
        SELECT lower(hex(randomblob(16))), ?, s.user_id, ?, ?, ?, u.email
        FROM signup s JOIN user u ON u.id=s.user_id AND u.email_verified=1
        WHERE s.event_id = ?
          AND s.status = 'confirmed'
          AND EXISTS (SELECT 1 FROM event_audit WHERE id = ?)
          AND ? = 1`,
    )
    .bind(
      operation,
      content.subject,
      content.text,
      Date.now(),
      eventId,
      operation,
      Number(notify),
    );
}
export async function saveEvent(
  db: Env["DB"],
  actor: Actor,
  input: unknown,
  id?: string,
  version?: number,
  notify = false,
) {
  requireOrganizer(actor);
  const old = id ? await findEvent(db, id) : null;
  // A past event that stays past is history: its places no longer limit it, and
  // nobody is emailed. Moved to an upcoming date, it's an upcoming event again.
  const history = Boolean(
    old &&
    patrolEnd(old) <= Date.now() &&
    !(
      Date.parse((input as { startsAt?: string })?.startsAt ?? "") > Date.now()
    ),
  );
  const parsed = (history ? eventValuesSchema : eventSchema).safeParse(
    withEventSettings(input, old ?? undefined),
  );
  if (!parsed.success)
    throw new RequestError(
      400,
      parsed.error.issues.find(
        (issue) => issue.message === orientationCapacityMessage,
      )?.message ??
        "Check the event type, date, capacity (1–100), volunteer limits (0–100), meeting point, and HTTPS map link.",
    );
  const data = {
    ...parsed.data,
    title: parsed.data.title ?? "",
    endTime: parsed.data.endTime ?? defaultEndTime,
  };
  const startsAt = new Date(data.startsAt).getTime();
  if (!Number.isFinite(startsAt))
    throw new RequestError(400, "Choose a valid event date.");
  const operation = crypto.randomUUID();
  const now = Date.now();
  try {
    if (!id) {
      id = crypto.randomUUID();
      const results = await db.batch([
        db
          .prepare(
            `INSERT INTO event (
              id, type, includes_orientation, starts_at, title, end_time, meeting_point, meeting_point_url,
              spots, min_medic_spots, min_new_volunteer_spots, max_new_volunteers, unregister_minutes,
              open, hidden, created_by, created_at, updated_at
            )
            SELECT ?, 'patrol', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
            WHERE ${writePermission(true)}`,
          )
          .bind(
            id,
            Number(data.includesOrientation),
            startsAt,
            data.title,
            data.endTime,
            data.meetingPoint,
            data.meetingPointUrl || null,
            data.spots,
            data.minMedicSpots,
            data.minNewVolunteerSpots,
            data.maxNewVolunteers,
            data.unregisterMinutes,
            Number(data.open),
            Number(data.hidden),
            actor.id,
            now,
            now,
            ...permissionValues(actor),
          ),
        eventAudit(db, operation, id, actor.id, "created", Object.keys(data)),
      ]);
      if (!results[0].meta.changes)
        throw new RequestError(
          403,
          "Organizer authorization changed. Sign in again.",
        );
    } else {
      if (!old) throw new RequestError(404, "Event not found.");
      if (old.cancelledAt)
        throw new RequestError(409, "Cancelled events cannot be edited.");
      const fields = Object.keys(data).filter((key) => {
        const expected =
          key === "startsAt"
            ? startsAt
            : key === "open" ||
                key === "hidden" ||
                key === "includesOrientation"
              ? Number(data[key])
              : key === "meetingPointUrl"
                ? data[key] || null
                : data[key as keyof typeof data];
        return old[key as keyof EventRow] !== expected;
      });
      if (!fields.length) return { operation, message: "No event changes." };
      if (old.includesOrientation && !data.includesOrientation)
        await assertOrientationKept(db, [old.id]);
      const results = await db.batch([
        db
          .prepare(
            `UPDATE event
            SET includes_orientation = ?, starts_at = ?,
                title = ?,
                end_time = ?,
                meeting_point = ?,
                meeting_point_url = ?,
                spots = ?,
                min_medic_spots = ?,
                min_new_volunteer_spots = ?,
                max_new_volunteers = ?,
                unregister_minutes = ?,
                open = ?,
                hidden = ?,
                updated_at = ?
            WHERE id = ?
              AND updated_at = ?
              AND cancelled_at IS NULL
              AND ${writePermission(true)}`,
          )
          .bind(
            Number(data.includesOrientation),
            startsAt,
            data.title,
            data.endTime,
            data.meetingPoint,
            data.meetingPointUrl || null,
            data.spots,
            data.minMedicSpots,
            data.minNewVolunteerSpots,
            data.maxNewVolunteers,
            data.unregisterMinutes,
            Number(data.open),
            Number(data.hidden),
            Math.max(now, old.updatedAt + 1),
            id,
            version ?? -1,
            ...permissionValues(actor),
          ),
        eventAudit(db, operation, id, actor.id, "updated", fields),
        notifyRoster(
          db,
          operation,
          id,
          eventChangedEmail({
            ...old,
            includesOrientation: Number(data.includesOrientation),
            startsAt,
            meetingPoint: data.meetingPoint,
          }),
          notify && !history && emailsEventChange(fields),
        ),
      ]);
      if (!results[0].meta.changes)
        throw new RequestError(
          409,
          "This event changed. Reload before editing it.",
        );
      if (old.seriesId) await ensurePatrolOccurrences(db, old.seriesId);
    }
    return { operation, message: "Event saved." };
  } catch (error) {
    return databaseWriteError(error);
  }
}

/** One transaction for existing snapshots only; never changes dates or templates.
 * A start time moves each event to that wall time on its own Vancouver date.
 * The audit insert is gated on EVERY selected version and current permission.
 * Event policy triggers abort the batch (including audits/mail) on any conflict. */
export async function bulkSaveEvents(
  db: Env["DB"],
  actor: Actor,
  input: unknown,
  notify = false,
) {
  requireOrganizer(actor);
  const parsed = bulkEventSchema.safeParse(input);
  if (!parsed.success)
    throw new RequestError(
      400,
      "Select 1–100 distinct events and choose supported fields to change.",
    );
  const {
    selection,
    changes: { startTime, ...changes },
  } = parsed.data;
  const oldRows = (
    await db
      .prepare(
        `SELECT ${eventColumns} FROM event e
    WHERE e.id IN (SELECT json_extract(value,'$.id') FROM json_each(?))`,
      )
      .bind(JSON.stringify(selection))
      .all<EventRow>()
  ).results;
  const oldById = new Map(oldRows.map((row) => [row.id, row]));
  // Dropping the orientation from selected events that need it.
  if (changes.includesOrientation === false)
    await assertOrientationKept(
      db,
      oldRows.filter((row) => row.includesOrientation).map((row) => row.id),
    );
  const operation = crypto.randomUUID();
  const now = Date.now();
  let changedCount = 0;
  const updates = selection.map((selected) => {
    const old = oldById.get(selected.id);
    if (
      !old ||
      old.cancelledAt ||
      old.startsAt <= now ||
      old.updatedAt !== selected.version
    )
      throw new RequestError(
        409,
        "A selected event changed or is no longer editable. Reload and select again. No events were saved.",
      );
    let startsAt = old.startsAt;
    if (startTime) {
      try {
        startsAt = Date.parse(
          vancouverInstant(
            `${vancouverInput(old.startsAt).slice(0, 10)}T${startTime}`,
          ),
        );
      } catch (error) {
        throw new RequestError(400, (error as Error).message);
      }
      if (startsAt <= now)
        throw new RequestError(
          400,
          "That start time is in the past for a selected event. No events were saved.",
        );
    }
    const next = {
      ...old,
      includesOrientation:
        changes.includesOrientation ?? Boolean(old.includesOrientation),
      spots: changes.spots ?? old.spots,
      minMedicSpots: changes.minMedicSpots ?? old.minMedicSpots,
      minNewVolunteerSpots:
        changes.minNewVolunteerSpots ?? old.minNewVolunteerSpots,
      maxNewVolunteers: changes.maxNewVolunteers ?? old.maxNewVolunteers,
    };
    if (!validOrientationCapacity(next))
      throw new RequestError(400, orientationCapacityMessage);
    const fields = Object.keys(changes).filter((key) => {
      const value = changes[key as keyof typeof changes];
      const normalized =
        typeof value === "boolean"
          ? Number(value)
          : key === "meetingPointUrl"
            ? value || null
            : value;
      return value !== undefined && old[key as keyof EventRow] !== normalized;
    });
    if (startsAt !== old.startsAt) fields.push("startsAt");
    const auditId = fields.length
      ? changedCount++ === 0
        ? operation
        : `${operation}:${old.id}`
      : null;
    const content = eventChangedEmail({
      ...old,
      includesOrientation: Number(next.includesOrientation),
      startsAt,
      meetingPoint: changes.meetingPoint ?? old.meetingPoint,
    });
    return {
      ...selected,
      startsAt,
      fields,
      auditId,
      notify: emailsEventChange(fields),
      subject: content.subject,
      body: content.text,
    };
  });
  const snapshots = JSON.stringify(updates);
  // JSON keeps a full 100-event selection below D1's bound-parameter limit.
  const guard = `${writePermission(true)} AND
    (SELECT count(*) FROM event e JOIN json_each(?) j ON e.id = json_extract(j.value,'$.id')
      WHERE e.updated_at = json_extract(j.value,'$.version')
        AND e.cancelled_at IS NULL AND e.starts_at > ${nowMsSql}
        AND NOT EXISTS(SELECT 1 FROM event_audit a WHERE a.event_id=e.id AND a.action='deleted')
        AND NOT EXISTS(SELECT 1 FROM patrol_series_audit a WHERE a.series_id=e.series_id AND a.action='deleted')) = ?`;
  const guardValues = () => [
    ...permissionValues(actor),
    snapshots,
    selection.length,
  ];
  const columns = {
    meetingPoint: "meeting_point",
    meetingPointUrl: "meeting_point_url",
    spots: "spots",
    minMedicSpots: "min_medic_spots",
    minNewVolunteerSpots: "min_new_volunteer_spots",
    maxNewVolunteers: "max_new_volunteers",
    unregisterMinutes: "unregister_minutes",
    includesOrientation: "includes_orientation",
    open: "open",
    hidden: "hidden",
  };
  const entries = Object.entries(changes).filter(
    ([, value]) => value !== undefined,
  );
  const assignments = [
    ...entries.map(([key]) => `${columns[key as keyof typeof columns]} = ?`),
    ...(startTime
      ? [
          `starts_at = (SELECT json_extract(s.value,'$.startsAt') FROM json_each(?) s
            WHERE json_extract(s.value,'$.id') = event.id)`,
        ]
      : []),
  ];
  try {
    const results = await db.batch<{ valid?: number }>([
      db.prepare(`SELECT (${guard}) AS valid`).bind(...guardValues()),
      db
        .prepare(
          `INSERT INTO event_audit (id,event_id,actor_id,action,changed_fields,created_at)
        SELECT json_extract(j.value,'$.auditId'),json_extract(j.value,'$.id'),?,'updated',json_extract(j.value,'$.fields'),?
        FROM json_each(?) j WHERE json_extract(j.value,'$.auditId') IS NOT NULL AND ${guard}`,
        )
        .bind(actor.id, now, snapshots, ...guardValues()),
      db
        .prepare(
          `UPDATE event SET ${assignments.join(", ")}, updated_at=max(updated_at+1,?)
        WHERE id IN (SELECT json_extract(j.value,'$.id') FROM json_each(?) j
          JOIN event_audit a ON a.id=json_extract(j.value,'$.auditId'))`,
        )
        .bind(
          ...entries.map(([key, value]) =>
            typeof value === "boolean"
              ? Number(value)
              : key === "meetingPointUrl"
                ? value || null
                : value,
          ),
          ...(startTime ? [snapshots] : []),
          now,
          snapshots,
        ),
      db
        .prepare(
          `INSERT INTO event_notification (id,operation_id,user_id,subject,body,created_at,delivery_to)
        SELECT lower(hex(randomblob(16))),?,s.user_id,json_extract(j.value,'$.subject'),json_extract(j.value,'$.body'),?,u.email
        FROM json_each(?) j JOIN event_audit a ON a.id=json_extract(j.value,'$.auditId')
        JOIN signup s ON s.event_id=a.event_id AND s.status='confirmed'
        JOIN user u ON u.id=s.user_id AND u.email_verified=1
        WHERE ?=1 AND json_extract(j.value,'$.notify')=1`,
        )
        .bind(operation, now, snapshots, Number(notify)),
    ]);
    if (
      !results[0].results[0]?.valid ||
      results[1].meta.changes !== changedCount
    )
      throw new RequestError(
        409,
        "A selected event or your organizer authorization changed. Reload and select again. No events were saved.",
      );
    if (startTime && changedCount)
      for (const seriesId of new Set(
        oldRows.flatMap((row) => (row.seriesId ? [row.seriesId] : [])),
      ))
        await ensurePatrolOccurrences(db, seriesId);
    return {
      ...(changedCount ? { operation } : {}),
      message: changedCount
        ? `${changedCount} selected ${changedCount === 1 ? "event" : "events"} saved. Dates and recurring series settings were kept.`
        : "No event changes.",
    };
  } catch (error) {
    return databaseWriteError(error);
  }
}

/** Keep every event and audit for organizer history, including empty events.
 * Closing the event and cancelling its roster commit together; signup triggers
 * reject any later/concurrent registration. Recurring rows prevent regeneration. */
export async function cancelEvent(
  db: Env["DB"],
  actor: Actor,
  id: string,
  version: number,
  reason: string,
  notify = false,
) {
  requireOrganizer(actor);
  const old = await findEvent(db, id);
  if (old.startsAt <= Date.now())
    throw new RequestError(409, "Past events cannot be cancelled.");
  const operation = crypto.randomUUID();
  const now = Date.now();
  const results = await db.batch([
    db
      .prepare(
        `UPDATE event
        SET cancelled_at = ?, open = 0, hidden = 1, updated_at = ?
        WHERE id = ?
          AND updated_at = ?
          AND cancelled_at IS NULL
          AND starts_at > ${nowMsSql}
          AND ${writePermission(true)}`,
      )
      .bind(
        now,
        Math.max(now, old.updatedAt + 1),
        id,
        version,
        ...permissionValues(actor),
      ),
    eventAudit(db, operation, id, actor.id, "cancelled", ["cancelledAt"]),
    notifyRoster(db, operation, id, eventCancelledEmail(old, reason), notify),
    db
      .prepare(
        `UPDATE signup
        SET status = 'cancelled', updated_at = ?
        WHERE event_id = ?
          AND status = 'confirmed'
          AND EXISTS(SELECT 1 FROM event_audit WHERE id = ?)`,
      )
      .bind(now, id, operation),
  ]);
  if (!results[0].meta.changes)
    throw new RequestError(
      409,
      "This event changed or was already cancelled. Reload the page.",
    );
  if (old.seriesId) await ensurePatrolOccurrences(db, old.seriesId);
  return {
    operation,
    message:
      "Event cancelled. Any current registrations were cancelled; history is available in the audit log.",
  };
}

/** Compatibility for old API clients: there is no separate deletion policy. */
export async function deleteEvent(
  db: Env["DB"],
  actor: Actor,
  id: string,
  version: number,
  notify = false,
) {
  return cancelEvent(db, actor, id, version, "", notify);
}

function queuePatrolActivity(db: Env["DB"], operation: string) {
  return db
    .prepare(
      `INSERT INTO patrol_activity (organizer_id,audit_id)
    SELECT u.id,a.id FROM event_audit a CROSS JOIN user u
    JOIN volunteer_status v ON v.user_id=u.id
    WHERE a.id=?
    AND u.role='organizer' AND v.active=1 AND u.deleted_at IS NULL AND u.id<>a.actor_id`,
    )
    .bind(operation);
}

export interface PatrolChange {
  id: string;
  eventId: string;
  name: string;
  action: "signup_joined" | "signup_cancelled";
  createdAt: number;
}

export async function patrolActivity(
  db: Env["DB"],
  actor: Actor,
  eventIds: string[],
) {
  requireOrganizer(actor);
  const rows = await db
    .prepare(
      `SELECT a.id, a.event_id AS eventId, a.action, a.created_at AS createdAt,
      ${profileDisplayNameSql} AS name
    FROM patrol_activity inbox JOIN event_audit a ON a.id=inbox.audit_id
    JOIN user u ON u.id=a.actor_id LEFT JOIN profile p ON p.user_id=u.id
    WHERE inbox.organizer_id=? AND a.event_id IN (SELECT value FROM json_each(?))
      AND ${writePermission(true)}
    ORDER BY a.created_at DESC, inbox.rowid DESC`,
    )
    .bind(actor.id, JSON.stringify(eventIds), ...permissionValues(actor))
    .all<PatrolChange>();
  return rows.results;
}

// A signup arriving after this card was rendered must remain unread.
export async function readPatrolChanges(
  db: Env["DB"],
  actor: Actor,
  eventId: string,
  ids: string[],
) {
  requireOrganizer(actor);
  await db
    .prepare(
      `DELETE FROM patrol_activity WHERE organizer_id=? AND audit_id IN (
      SELECT id FROM event_audit WHERE event_id=? AND id IN (SELECT value FROM json_each(?))
    ) AND ${writePermission(true)}`,
    )
    .bind(actor.id, eventId, JSON.stringify(ids), ...permissionValues(actor))
    .run();
}

export async function changeSignup(
  db: Env["DB"],
  actor: Actor,
  eventId: string,
  action: "join" | "cancel",
) {
  if (!actor) throw new RequestError(401, "Sign in to register.");
  requireVolunteer(actor);
  if (action === "join") await ensurePatrolOccurrences(db);
  const event = await findEvent(db, eventId);
  const now = Date.now();
  const closesAt = signupDeadline(event, actor.role === "organizer");
  if (closesAt <= now)
    throw new RequestError(
      409,
      action === "join"
        ? "Registration has closed for this event."
        : "Unregistering has closed for this event.",
    );
  // Past the volunteers' deadline, only an organizer can still be here.
  const late = signupDeadline(event) <= now;
  // Once started, guard the deadline against concurrent edits and the clock.
  const openSql = `(e.starts_at > ${nowMsSql} OR (e.starts_at = ? AND e.end_time = ?
    AND e.unregister_minutes = ? AND ? > ${nowMsSql}))`;
  const openArgs = [
    event.startsAt,
    event.endTime ?? defaultEndTime,
    event.unregisterMinutes,
    closesAt,
  ];
  const operation = crypto.randomUUID();
  try {
    if (action === "join") {
      const results = await db.batch([
        db
          .prepare(
            // After the volunteers' deadline the database requires an organizer's added_by.
            `INSERT INTO signup (id, event_id, user_id, added_by, status, created_at, updated_at)
            SELECT ?, ?, ?, ?, 'confirmed', ?, ?
            WHERE ${writePermission(late)}
              AND EXISTS(SELECT 1 FROM event e WHERE e.id = ? AND ${openSql})`,
          )
          .bind(
            crypto.randomUUID(),
            eventId,
            actor.id,
            late ? actor.id : null,
            now,
            now,
            ...permissionValues(actor),
            eventId,
            ...openArgs,
          ),
        eventAudit(db, operation, eventId, actor.id, "signup_joined"),
        queuePatrolActivity(db, operation),
      ]);
      if (!results[0].meta.changes)
        throw new RequestError(403, "Your sign-in changed. Sign in again.");
    } else {
      const results = await db.batch([
        db
          .prepare(
            `UPDATE signup
            SET status = 'cancelled', updated_at = ?
            WHERE event_id = ?
              AND user_id = ?
              AND status = 'confirmed'
              AND EXISTS(
                SELECT 1 FROM event e
                WHERE e.id = signup.event_id AND ${openSql}
              )
              AND ${writePermission(late)}`,
          )
          .bind(
            now,
            eventId,
            actor.id,
            ...openArgs,
            ...permissionValues(actor),
          ),
        eventAudit(db, operation, eventId, actor.id, "signup_cancelled"),
        queuePatrolActivity(db, operation),
      ]);
      if (!results[0].meta.changes)
        throw new RequestError(409, "You are not registered for this event.");
    }
    return {
      operation,
      message:
        action === "join"
          ? "Your registration is confirmed."
          : "Your registration was cancelled.",
    };
  } catch (error) {
    return databaseWriteError(error);
  }
}

export async function editManualSignup(
  db: Env["DB"],
  actor: Actor,
  id: string,
  version: number,
  input: unknown,
) {
  requireOrganizer(actor);
  const parsed = manualSignupSchema.safeParse(input);
  if (!parsed.success)
    throw new RequestError(
      400,
      "Enter a name of 1–200 characters and valid roles.",
    );
  const row = await db
    .prepare(
      `SELECT event_id AS eventId, manual_name AS name, manual_medic AS medic, manual_new AS newVolunteer
     FROM signup WHERE id=? AND updated_at=? AND status='confirmed' AND user_id IS NULL`,
    )
    .bind(id, version)
    .first<{
      eventId: string;
      name: string;
      medic: number;
      newVolunteer: number;
    }>();
  const stale =
    "This registration changed or is unavailable. Refresh and try again.";
  if (!row) throw new RequestError(409, stale);
  const { name, medic, newVolunteer } = parsed.data;
  const fields = [];
  if (name !== row.name) fields.push("name");
  if (medic !== Boolean(row.medic)) fields.push("medic");
  if (newVolunteer !== Boolean(row.newVolunteer)) fields.push("newVolunteer");
  if (!fields.length) return { message: "No changes to save." };
  if (
    fields.includes("newVolunteer") &&
    newVolunteer &&
    !(await findEvent(db, row.eventId)).includesOrientation
  )
    throw new RequestError(
      409,
      "New volunteers need an event with orientation.",
    );
  // Only badge edits trigger the database's capacity checks.
  const badges = fields.includes("medic") || fields.includes("newVolunteer");
  const operation = crypto.randomUUID();
  try {
    const results = await db.batch([
      db
        .prepare(
          `UPDATE signup SET manual_name=?, updated_at=max(updated_at+1,?)
          ${badges ? ", manual_medic=?, manual_new=?" : ""}
          WHERE id=? AND event_id=? AND updated_at=? AND status='confirmed' AND user_id IS NULL
          AND EXISTS (SELECT 1 FROM event e WHERE e.id=signup.event_id AND e.cancelled_at IS NULL)
          AND ${writePermission(true)}`,
        )
        .bind(
          name,
          Date.now(),
          ...(badges ? [Number(medic), Number(newVolunteer)] : []),
          id,
          row.eventId,
          version,
          ...permissionValues(actor),
        ),
      eventAudit(
        db,
        operation,
        row.eventId,
        actor.id,
        "signup_manually_edited",
        fields,
      ),
    ]);
    if (!results[0].meta.changes) throw new RequestError(409, stale);
    return { operation, message: "Volunteer updated." };
  } catch (error) {
    return databaseWriteError(error);
  }
}

export async function addManualSignup(
  db: Env["DB"],
  actor: Actor,
  eventId: string,
  input: unknown,
) {
  requireOrganizer(actor);
  const parsed = manualSignupSchema.safeParse(input);
  if (!parsed.success)
    throw new RequestError(
      400,
      "Enter a name of 1–200 characters and valid roles.",
    );
  await ensurePatrolOccurrences(db);
  const event = await findEvent(db, eventId);
  if (parsed.data.newVolunteer && !event.includesOrientation)
    throw new RequestError(
      409,
      "New volunteers need an event with orientation.",
    );
  const operation = crypto.randomUUID();
  const now = Date.now();
  try {
    const results = await db.batch([
      db
        .prepare(
          `INSERT INTO signup (id, event_id, added_by, manual_name, manual_medic, manual_new, created_at, updated_at)
        SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${writePermission(true)}`,
        )
        .bind(
          crypto.randomUUID(),
          eventId,
          actor.id,
          parsed.data.name,
          Number(parsed.data.medic),
          Number(parsed.data.newVolunteer),
          now,
          now,
          ...permissionValues(actor),
        ),
      eventAudit(db, operation, eventId, actor.id, "signup_manually_added", [
        "name",
        "medic",
        "newVolunteer",
      ]),
    ]);
    if (!results[0].meta.changes)
      throw new RequestError(403, "Your sign-in changed. Sign in again.");
    return { operation, message: "Volunteer added." };
  } catch (error) {
    return databaseWriteError(error);
  }
}

/** Safe roster for approved event viewers. Recheck visibility in SQL rather than
 * trusting event IDs supplied by a caller. Never return IDs or private profiles. */
export async function listPublicRosters(
  db: Env["DB"],
  actor: Actor,
  eventIds: string[],
): Promise<PublicRoster> {
  requireVolunteer(actor);
  const ids = eventIds.slice(0, 100);
  if (!ids.length) return { people: [], version: "" };
  const now = Date.now();
  // A running patrol keeps its roster until it moves to past events.
  const running = await runningPatrolIds(db, now);
  const rows = await db
    .prepare(
      `SELECT s.id AS membership, s.user_id AS attendeeIdentity, s.event_id AS eventId,
    ${rosterNameSql} AS name,
    ${signupCategorySql()} AS category,
    ${signupMedicMarkSql()} AS medicMark
    FROM signup s JOIN event e ON e.id = s.event_id
    LEFT JOIN profile p ON p.user_id = s.user_id LEFT JOIN user u ON u.id = s.user_id
     WHERE s.status = 'confirmed' AND e.id IN (SELECT value FROM json_each(?))
      AND e.cancelled_at IS NULL
      AND ${volunteerEventVisibilitySql(actor)}
      AND (e.id IN (SELECT value FROM json_each(?)) OR (e.starts_at > ? AND (${recurringSignupWindowSql()} OR EXISTS(
        SELECT 1 FROM signup own WHERE own.event_id = e.id AND own.user_id = ? AND own.status = 'confirmed'
      ))))
      AND (e.series_id IS NULL OR e.hidden = 0)
      AND ((e.series_id IS NOT NULL AND e.hidden = 0) OR (e.open = 1 AND e.hidden = 0)
        OR EXISTS (SELECT 1 FROM signup own WHERE own.event_id = e.id AND own.user_id = ? AND own.status = 'confirmed'))
    ORDER BY s.event_id, s.created_at, s.id LIMIT 10000`,
    )
    // One JSON binding keeps a full 100-event page below D1's 100-parameter limit.
    .bind(JSON.stringify(ids), running, now, actor.id, actor.id)
    .all<
      PublicRosterRow & {
        membership: string;
        attendeeIdentity: string | null;
      }
    >();
  const people = rows.results.map((row) => ({
    eventId: row.eventId,
    name: row.name,
    category: row.category,
    medicMark: row.medicMark,
  }));
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(
      JSON.stringify(
        rows.results.map((row, index) => [
          row.membership,
          row.attendeeIdentity,
          people[index],
        ]),
      ),
    ),
  );
  return {
    people,
    version: [...new Uint8Array(digest)]
      .map((byte) => byte.toString(16).padStart(2, "0"))
      .join(""),
  };
}

export async function listRosters(
  db: Env["DB"],
  actor: Actor,
  eventIds: string[],
) {
  requireOrganizer(actor);
  if (!eventIds.length) return [];
  // Management can show 100 upcoming dates and 100 past dates together.
  const ids = eventIds.slice(0, 200);
  const rows = await db
    .prepare(
      `SELECT s.id, s.event_id AS eventId, s.user_id AS userId, s.created_at AS registeredAt, s.updated_at AS signupVersion,
        ${rosterNameSql} AS name,
        CASE WHEN s.user_id IS NULL THEN trim(s.manual_name)
          ELSE coalesce(nullif(${profileFullNameSql}, ''), nullif(trim(u.name), ''), 'Outreach Volunteer')
        END AS fullName,
        ${signupCategorySql()} AS category,
        ${signupMedicMarkSql()} AS medicMark,
        adder.id AS addedById,
        CASE WHEN adder.id IS NOT NULL THEN ${personDisplayNameSql({
          firstName: "adder_profile.first_name",
          lastName: "adder_profile.last_name",
          preferredName: "adder_profile.preferred_name",
          legacyName: "adder.name",
        })} END AS addedByName,
         coalesce(v.patrol_approved, 0) AS patrolApproved, coalesce(v.updated_at, 0) AS statusVersion,
         approver_profile.user_id AS patrolApprovedById,
         CASE WHEN approver.id IS NOT NULL THEN ${personDisplayNameSql({
           firstName: "approver_profile.first_name",
           lastName: "approver_profile.last_name",
           preferredName: "approver_profile.preferred_name",
           legacyName: "approver.name",
         })} END AS patrolApprovedByName,
         s.patrol_approved_at AS patrolApprovedAt
      FROM signup s
      JOIN event e ON e.id = s.event_id
      LEFT JOIN profile p ON p.user_id = s.user_id
       LEFT JOIN user u ON u.id = s.user_id
       LEFT JOIN volunteer_status v ON v.user_id = s.user_id
       LEFT JOIN user approver ON approver.id = s.patrol_approved_by AND approver.deleted_at IS NULL
       LEFT JOIN profile approver_profile ON approver_profile.user_id = approver.id
       LEFT JOIN user adder ON adder.id = s.added_by AND adder.deleted_at IS NULL
       LEFT JOIN profile adder_profile ON adder_profile.user_id = adder.id
       WHERE s.event_id IN (SELECT value FROM json_each(?)) AND s.status = 'confirmed'
       ORDER BY s.event_id, s.created_at, s.id
       LIMIT 20000`,
    )
    .bind(JSON.stringify(ids))
    .all<RosterRow>();
  return rows.results;
}

export async function manageSignup(
  db: Env["DB"],
  actor: Actor,
  signupId: string,
  destination: string | undefined,
  reason: string,
  notify = false,
  overLimits = false,
) {
  requireOrganizer(actor);
  if (destination) await ensurePatrolOccurrences(db);
  const row = await db
    .prepare(
      `SELECT event_id AS eventId, user_id AS userId, manual_name AS manualName,
        manual_medic AS manualMedic, manual_new AS manualNew
      FROM signup
      WHERE id = ? AND status = 'confirmed'`,
    )
    .bind(signupId)
    .first<{
      eventId: string;
      userId: string | null;
      manualName: string | null;
      manualMedic: number;
      manualNew: number;
    }>();
  if (!row) throw new RequestError(404, "Registration not found.");
  const old = await findEvent(db, row.eventId);
  if (destination === row.eventId)
    throw new RequestError(400, "Choose a different event.");
  const next = destination ? await findEvent(db, destination) : null;
  const person = {
    userId: row.userId,
    medic: Boolean(row.manualMedic),
    newVolunteer: Boolean(row.manualNew),
  };
  if (next && !overLimits) await requireWithinLimits(db, actor, next, [person]);
  const email = registrationChangedEmail(old, next, reason);
  const operation = crypto.randomUUID();
  const now = Date.now();
  try {
    const statements = [
      db
        .prepare(
          `UPDATE signup
          SET status = 'cancelled', updated_at = ?
          WHERE id = ?
            AND status = 'confirmed'
            AND ${writePermission(true)}`,
        )
        .bind(now, signupId, ...permissionValues(actor)),
      eventAudit(
        db,
        operation,
        row.eventId,
        actor.id,
        next ? "signup_moved" : "signup_removed",
      ),
    ];
    if (next)
      statements.push(
        db
          .prepare(
            `INSERT INTO signup (id, event_id, user_id, added_by, manual_name, manual_medic, manual_new, over_limits, status, created_at, updated_at,
              patrol_approved_by, patrol_approved_at)
            SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?, moved.patrol_approved_by, moved.patrol_approved_at
            FROM signup moved WHERE EXISTS(SELECT 1 FROM event_audit WHERE id = ?) AND moved.id = ?`,
          )
          .bind(
            crypto.randomUUID(),
            next.id,
            row.userId,
            actor.id,
            row.manualName,
            row.manualMedic,
            row.manualNew,
            Number(overLimits),
            now,
            now,
            operation,
            signupId,
          ),
      );
    statements.push(
      db
        .prepare(
          `INSERT INTO event_notification (id, operation_id, user_id, subject, body, created_at, delivery_to)
          SELECT ?, ?, ?, ?, ?, ?, email FROM user
          WHERE id=? AND email_verified=1 AND EXISTS(SELECT 1 FROM event_audit WHERE id = ?) AND ? = 1
            AND EXISTS(SELECT 1 FROM event e WHERE e.id IN (?, ?) AND e.starts_at > ${nowMsSql})`,
        )
        .bind(
          crypto.randomUUID(),
          operation,
          row.userId,
          email.subject,
          email.text,
          now,
          row.userId,
          operation,
          Number(notify),
          row.eventId,
          next?.id ?? row.eventId,
        ),
    );
    const results = await db.batch(statements);
    if (!results[0].meta.changes)
      throw new RequestError(
        409,
        "This registration changed. Reload the page.",
      );
    return {
      operation,
      message: next ? "Registration moved." : "Registration removed.",
    };
  } catch (error) {
    if (next && placesRefused(error))
      await requireWithinLimits(
        db,
        actor,
        await findEvent(db, next.id),
        [person],
        true,
      );
    return databaseWriteError(error);
  }
}
