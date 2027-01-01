import { z } from "zod";
import {
  accessRegistrationCancelledEmail,
  accessRegistrationCancelledTemplate,
  applicationApprovedNoticeEmail,
  applicationRejectedEmail,
  rolesChangedEmail,
  volunteerAccessEmail,
} from "../../data/email-templates";
import { contactEmail } from "../../data/site";
import { emailButtonValue } from "./notifications";
import {
  accessManagerSql,
  requireAccessManager,
  requireOrganizer,
  writePermission,
  permissionValues,
  type Actor,
} from "./access";
import {
  normalizeCertifications,
  normalizeTrainingAnswers,
  type ApplicationAnswers,
  type SubmittedApplication,
} from "../../data/application";
import { RequestError } from "../http";
import { databaseWriteError } from "./errors";
import {
  applicationReadyForReviewSql,
  applicationStatusSql,
  attendeeCategorySql,
  medicMarkSql,
  nowMsSql,
  personDisplayNameSql,
  profileDisplayNameSql,
  profileFullNameSql,
} from "./sql";
import type {
  ApplicationSort,
  ApplicationApprovalFilter,
  ApplicationStatus,
  DirectoryRole,
  VolunteerSort,
  VolunteerSortDirection,
} from "../../data/volunteer-list";
import {
  accountRoleKeys,
  hasFullAccess,
  heldRoles,
  type AccountRoles,
} from "../../data/account-roles";
import {
  applicationStatusKeys,
  directoryRoleKeys,
  directoryView,
  type DirectoryPerson,
  type DirectoryListState,
} from "../../data/volunteer-list";

/** Role filters and the custom sort orders shared by both directories. */
interface DirectoryRoleOptions {
  roles?: DirectoryRole[];
  roleOrder?: DirectoryRole[];
  statusOrder?: ApplicationStatus[];
}

export interface VolunteerRow {
  id: string;
  name: string;
  role: "volunteer" | "organizer";
  developerLabel?: number;
  directorLabel?: number;
  teamLead?: number;
  operations?: number;
  active: number;
  applicationApproved: number;
  applicationReadyForReview: number;
  applicationRejectionReason: string | null;
  patrolApproved: number;
  ownVest?: number;
  /** When they asked about buying a vest. Only loaded for a profile. */
  vestInterestAt?: number | null;
  /** Marked as an OG, with no patrol yet. Only loaded for a profile. */
  ogUnmarkable?: number;
  /** Sign-ups deactivating them would cancel. Only loaded for a profile. */
  upcomingSignups?: number;
  /** The viewer can't change director or developer access. Only loaded for a
   * profile. */
  accessLocked?: number;
  updatedAt: number;
  twoFactorEnabled: number;
}

export async function listVolunteers(
  db: Env["DB"],
  actor: Actor,
  search = "",
  sort: VolunteerSort = "role",
  direction: VolunteerSortDirection = "asc",
  {
    roles = [],
    roleOrder = directoryRoleKeys("volunteers"),
  }: DirectoryRoleOptions = {},
) {
  return listPeople(db, actor, false, {
    search,
    approval: [],
    roles,
    roleOrder,
    statusOrder: applicationStatusKeys,
    sort,
    direction,
  });
}

export async function listApplications(
  db: Env["DB"],
  actor: Actor,
  search = "",
  approval: ApplicationApprovalFilter | readonly ApplicationStatus[] = "all",
  sort: ApplicationSort = "progress",
  direction: VolunteerSortDirection = "asc",
  {
    roles = [],
    roleOrder = directoryRoleKeys("applications"),
    statusOrder = applicationStatusKeys,
  }: DirectoryRoleOptions = {},
) {
  return listPeople(db, actor, true, {
    search,
    approval:
      approval === "all"
        ? []
        : typeof approval === "string"
          ? [approval]
          : [...approval],
    roles,
    roleOrder,
    statusOrder,
    sort,
    direction,
  });
}

/** Count the full review queue without loading directory rows or private answers. */
export async function countReadyApplications(db: Env["DB"], actor: Actor) {
  requireOrganizer(actor);
  return (
    (await db
      .prepare(
        `SELECT count(*) AS count
         FROM user u JOIN profile p ON p.user_id = u.id
         JOIN volunteer_status v ON v.user_id = u.id
         WHERE u.deleted_at IS NULL AND (${applicationStatusSql}) = 'awaiting'`,
      )
      .first<number>("count")) ?? 0
  );
}

async function listPeople(
  db: Env["DB"],
  actor: Actor,
  applications: boolean,
  state: DirectoryListState,
) {
  requireOrganizer(actor);
  // A profile is created only on submission; private drafts never enter either
  // directory. Load the small directory once; server and browser share its view.
  // Application badges show submitted medic-team interest, not approval or
  // patrol eligibility. Approved volunteers retain the shared roster mark.
  const directoryMedicMarkSql = applications
    ? "EXISTS (SELECT 1 FROM json_each(p.teams) WHERE value = 'medic')"
    : medicMarkSql("u.id");
  // Completion dates the last applicant prerequisite, not account creation,
  // organizer approval, or patrol signup. SQLite max keeps missing steps null.
  const applicationCompletedAtSql =
    "max(p.registered_at, p.naloxone_completed_at)";
  const { results: allRows } = await db
    .prepare(
      `SELECT u.id, ${profileDisplayNameSql} AS name,
         ${profileDisplayNameSql} || ' ' || ${profileFullNameSql} AS searchName,
         ${applicationStatusSql} AS status, u.role, u.developer_label AS developerLabel, u.director_label AS directorLabel, u.team_lead AS teamLead, u.operations, u.two_factor_enabled AS twoFactorEnabled,
        v.active, v.registration_approved AS applicationApproved, v.application_rejection_reason AS applicationRejectionReason, v.patrol_approved AS patrolApproved, v.own_vest AS ownVest, v.updated_at AS updatedAt,
        ${applicationReadyForReviewSql} AS applicationReadyForReview,
        ${applicationCompletedAtSql} AS applicationCompletedAt,
        ${attendeeCategorySql("u.id")} AS category,
        ${directoryMedicMarkSql} AS medicMark
       FROM user u JOIN profile p ON p.user_id = u.id
       JOIN volunteer_status v ON v.user_id = u.id
       WHERE u.deleted_at IS NULL
         ${applications ? "" : "AND v.registration_approved = 1"}`,
    )
    .all<VolunteerRow & DirectoryPerson>();
  return {
    ...directoryView(
      allRows,
      applications ? "applications" : "volunteers",
      state,
    ),
    allRows,
  };
}

export function findVolunteer(db: Env["DB"], actor: Actor, userId: string) {
  requireOrganizer(actor);
  return db
    .prepare(
      `SELECT u.id, ${profileDisplayNameSql} AS name, u.role, u.developer_label AS developerLabel, u.director_label AS directorLabel, u.team_lead AS teamLead, u.operations, u.two_factor_enabled AS twoFactorEnabled,
        v.active, v.registration_approved AS applicationApproved, v.application_rejection_reason AS applicationRejectionReason, v.patrol_approved AS patrolApproved, v.own_vest AS ownVest, v.updated_at AS updatedAt,
        v.patrol_approved = 1 AND v.approved_by IS NOT v.user_id AND NOT EXISTS (
          SELECT 1 FROM signup s JOIN event e ON e.id = s.event_id
          WHERE s.user_id = u.id AND s.status = 'confirmed' AND e.cancelled_at IS NULL AND e.starts_at <= ${nowMsSql}
        ) AS ogUnmarkable,
        (SELECT count(*) FROM signup s JOIN event e ON e.id = s.event_id
          WHERE s.user_id = u.id AND s.status = 'confirmed' AND e.cancelled_at IS NULL AND e.starts_at > ${nowMsSql}
        ) AS upcomingSignups,
        v.vest_interest_at AS vestInterestAt,
        NOT ${accessManagerSql} AS accessLocked,
        ${applicationReadyForReviewSql} AS applicationReadyForReview
      FROM user u JOIN profile p ON p.user_id=u.id
      JOIN volunteer_status v ON v.user_id=u.id WHERE u.id=? AND u.deleted_at IS NULL`,
    )
    .bind(actor.id, userId)
    .first<VolunteerRow>();
}

/** Log before reading sensitive answers; failed logging means no disclosure. */
export async function viewVolunteerProfile(
  db: Env["DB"],
  actor: Actor,
  userId: string,
) {
  requireOrganizer(actor);
  const subject = await db
    .prepare(
      "SELECT user_id FROM profile p JOIN user u ON u.id=p.user_id WHERE p.user_id=? AND u.deleted_at IS NULL",
    )
    .bind(userId)
    .first();
  if (!subject) throw new RequestError(404, "Volunteer not found.");
  const accessId = crypto.randomUUID();
  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO audit_log (id, actor_id, subject_id, action, created_at)
        SELECT ?, ?, ?, 'profile_viewed', ?
        WHERE ${writePermission(true)}`,
      )
      .bind(accessId, actor.id, userId, Date.now(), ...permissionValues(actor)),
    db
      .prepare(
        `SELECT coalesce(first_name, '') AS firstName, coalesce(middle_names, '') AS middleNames,
          coalesce(last_name, '') AS lastName, preferred_name AS preferredName,
          coalesce(pronouns, '') AS pronouns,
          phone, birth_date AS birthDate,
          emergency_contact_name AS emergencyName,
          emergency_contact_phone AS emergencyPhone,
          emergency_contact_relationship AS emergencyRelationship,
          heard_about_us AS heardAboutUs,
          heard_about_us_sources AS heardAboutUsSources,
          coalesce(heard_about_us_other, '') AS heardAboutUsOther,
          motivation, teams,
          medical_certification AS certification, training_experience AS experience,
          medical_certifications AS certifications,
          relevant_training AS training, other_training AS otherTraining,
          expired_first_aid_details AS expiredFirstAidDetails,
          crisis_intervention_details AS crisisInterventionDetails,
          relevant_experience AS relevantExperience, other_experience AS otherExperience,
          coalesce(medical_certification_expiry, '') AS certificationExpiry,
          coalesce(medical_conditions, '') AS medicalConditions,
          u.email, p.registered_at AS submittedAt,
          p.code_of_conduct_version AS codeOfConductVersion,
          p.code_of_conduct_accepted_at AS codeOfConductAcceptedAt,
          p.naloxone_completed_at AS naloxoneCompletedAt,
          p.submitted_application AS submission
        FROM profile p JOIN user u ON u.id = p.user_id
        WHERE p.user_id = ? AND u.deleted_at IS NULL AND EXISTS(SELECT 1 FROM audit_log WHERE id = ?)`,
      )
      .bind(userId, accessId),
    // approved_by belongs to the new volunteer status. The latest application-status
    // audit identifies the current approver only while the application is approved.
    // Historical approvals without such an audit deliberately stay unattributed.
    // Link only to profiles the organizer-only detail route can still resolve.
    db
      .prepare(
        `SELECT approver.id, ${personDisplayNameSql({
          firstName: "approver_profile.first_name",
          lastName: "approver_profile.last_name",
          preferredName: "approver_profile.preferred_name",
          legacyName: "approver.name",
        })} AS name,
           CASE WHEN approver.deleted_at IS NULL AND EXISTS (
             SELECT 1 FROM volunteer_status WHERE user_id=approver.id
           ) THEN approver_profile.user_id END AS profileId,
           a.created_at AS approvedAt
        FROM audit_log a JOIN user approver ON approver.id=a.actor_id
        LEFT JOIN profile approver_profile ON approver_profile.user_id=approver.id
        JOIN volunteer_status v ON v.user_id=a.subject_id
        WHERE a.subject_id=? AND v.registration_approved=1
          AND a.action='approval_changed'
          AND EXISTS (SELECT 1 FROM json_each(a.changed_fields)
            WHERE value IN ('applicationApproved', 'registrationApproved'))
          AND EXISTS (SELECT 1 FROM audit_log WHERE id=?)
        ORDER BY a.created_at DESC, a.rowid DESC LIMIT 1`,
      )
      .bind(userId, accessId),
  ]);
  if (!results[0].meta.changes)
    throw new RequestError(403, "Your access changed. Sign in again.");
  const row = results[1].results[0] as
    | (Omit<
        ApplicationAnswers,
        | "teams"
        | "certifications"
        | "training"
        | "relevantExperience"
        | "heardAboutUsSources"
      > & {
        teams: string;
        certifications: string;
        training: string;
        relevantExperience: string | null;
        heardAboutUsSources: string | null;
        email: string;
        submittedAt: number;
        codeOfConductVersion: string | null;
        codeOfConductAcceptedAt: number | null;
        naloxoneCompletedAt: number | null;
        submission: string | null;
      })
    | undefined;
  if (!row) return null;
  const {
    email,
    submittedAt,
    codeOfConductVersion,
    codeOfConductAcceptedAt,
    naloxoneCompletedAt,
    submission,
    ...answers
  } = row;
  const applicationApprovedBy = results[2].results[0] as
    | { id: string; profileId: string | null; name: string; approvedAt: number }
    | undefined;
  const sources = row.heardAboutUsSources
    ? (JSON.parse(row.heardAboutUsSources) as string[])
    : [];
  return {
    // Read the original only through the same audited, authorized disclosure.
    submission: submission
      ? (JSON.parse(submission) as SubmittedApplication)
      : null,
    answers: {
      ...answers,
      heardAboutUsSources: sources,
      heardAboutUsOther: sources.includes("other") ? row.heardAboutUsOther : "",
      teams: JSON.parse(row.teams) as string[],
      certifications: normalizeCertifications(
        JSON.parse(row.certifications) as string[],
      ),
      ...normalizeTrainingAnswers({
        training: JSON.parse(row.training) as string[],
        otherTraining: row.otherTraining,
        expiredFirstAidDetails: row.expiredFirstAidDetails,
        crisisInterventionDetails: row.crisisInterventionDetails,
        relevantExperience: row.relevantExperience
          ? (JSON.parse(row.relevantExperience) as string[])
          : null,
        otherExperience: row.otherExperience,
      }),
    } satisfies ApplicationAnswers,
    email,
    applicationApprovedBy: applicationApprovedBy ?? null,
    submittedAt: new Date(submittedAt).toISOString(),
    naloxoneCompletedAt,
    codeOfConductVersion,
    codeOfConductAcceptedAt:
      codeOfConductAcceptedAt === null
        ? null
        : new Date(codeOfConductAcceptedAt).toISOString(),
  };
}

export const statusSchema = z.strictObject({
  userId: z.string().min(1).max(200),
  version: z.number().int().nonnegative(),
  active: z.boolean(),
  applicationApproved: z.boolean().optional(),
  approvalMessage: z.string().trim().max(2000).optional(),
  // Accept older open organizer forms; new clients use applicationApproved.
  registrationApproved: z.boolean().optional(),
  // Older open pages still send this retired approval. It is ignored.
  patrolApproved: z.boolean().optional(),
  notify: z.boolean().default(false),
  /** Sent to the volunteer when an organizer revokes an approval. */
  reason: z.string().trim().min(1).max(2000).optional(),
});
export async function setVolunteerStatus(
  db: Env["DB"],
  actor: Actor,
  input: unknown,
  /** Also tell the organization inbox when an application is approved. */
  staffNotice = false,
) {
  requireOrganizer(actor);
  const parsed = statusSchema.safeParse(input);
  if (!parsed.success)
    throw new RequestError(400, "Choose a volunteer and their access status.");
  const { userId, version, active, notify, reason } = parsed.data;
  const old = await db
    .prepare(
      `SELECT u.role, v.active, v.registration_approved AS applicationApproved, v.patrol_approved AS patrolApproved,
        ${profileDisplayNameSql} AS name
      FROM volunteer_status v
      JOIN user u ON u.id = v.user_id
      LEFT JOIN profile p ON p.user_id = v.user_id
      WHERE v.user_id = ?`,
    )
    .bind(userId)
    .first<{
      role: "volunteer" | "organizer";
      active: number;
      applicationApproved: number;
      patrolApproved: number;
      name: string;
    }>();
  if (!old) throw new RequestError(404, "Volunteer not found.");
  if (old.role === "organizer") await requireAccessManager(db, actor);
  if (
    parsed.data.applicationApproved !== undefined &&
    parsed.data.registrationApproved !== undefined &&
    parsed.data.applicationApproved !== parsed.data.registrationApproved
  )
    throw new RequestError(400, "Choose one application approval status.");
  // The SQL column keeps its legacy name; omission preserves existing approval.
  const applicationApproved =
    parsed.data.applicationApproved ??
    parsed.data.registrationApproved ??
    Boolean(old.applicationApproved);
  const approvalMessage = parsed.data.approvalMessage;
  // Another organizer approved first, so this form is out of date.
  if (approvalMessage && applicationApproved && old.applicationApproved)
    throw new RequestError(
      409,
      "This volunteer's status changed. Reload before saving.",
    );
  if (approvalMessage && (!applicationApproved || !notify))
    throw new RequestError(
      400,
      "A welcome message requires an application approval email.",
    );
  if (applicationApproved && !old.applicationApproved) {
    const blocked = await db
      .prepare(
        // Keep the Naloxone prerequisite and legacy exemptions while Discord is paused.
        `SELECT 1 FROM discord_requirement r
      LEFT JOIN profile p ON p.user_id=r.user_id
      /* LEFT JOIN discord_link d ON d.user_id=r.user_id */
      WHERE r.user_id=? AND (p.naloxone_completed_at IS NULL
        /* OR d.completed_at IS NULL OR d.member_verified_at IS NULL */)`,
      )
      .bind(userId)
      .first();
    if (blocked)
      throw new RequestError(
        409,
        // "The applicant must complete Naloxone 101 and connect Discord with verified server membership before approval.",
        "The applicant must complete Naloxone 101 before approval.",
      );
  }
  const fields = (
    [
      old.active !== Number(active) && "active",
      old.applicationApproved !== Number(applicationApproved) &&
        "applicationApproved",
    ] as const
  ).filter((field) => field !== false);
  if (
    reason !== undefined &&
    !(old.applicationApproved && !applicationApproved)
  )
    throw new RequestError(
      400,
      "A reason can only be given when revoking an approval.",
    );
  if (!fields.length)
    return { operation: crypto.randomUUID(), message: "No access changes." };
  const email = volunteerAccessEmail(
    {
      active,
      applicationApproved,
      patrolApproved: Boolean(old.patrolApproved),
    },
    fields,
    actor.name,
    reason,
    approvalMessage,
  );
  const notice =
    staffNotice && applicationApproved && !old.applicationApproved
      ? applicationApprovedNoticeEmail({
          applicant: old.name || "Unnamed applicant",
          approvedBy: actor.name,
          profilePath: `/volunteers/${encodeURIComponent(userId)}`,
        })
      : undefined;
  const operation = crypto.randomUUID();
  const now = Math.max(Date.now(), version + 1);
  // Vancouver dates cannot be formatted in SQL. Registrations made after this
  // read fall back to the undated template inside the atomic write.
  const upcoming = await db
    .prepare(
      `SELECT e.id, e.starts_at AS startsAt
      FROM signup s JOIN event e ON e.id = s.event_id
      WHERE s.user_id = ? AND s.status = 'confirmed' AND e.starts_at > ?`,
    )
    .bind(userId, now)
    .all<{ id: string; startsAt: number }>();
  const cancellations = JSON.stringify(
    Object.fromEntries(
      upcoming.results.map((event) => [
        event.id,
        accessRegistrationCancelledEmail(event.startsAt),
      ]),
    ),
  );
  try {
    const results = await db.batch([
      db
        .prepare(
          `UPDATE volunteer_status
          SET active = ?,
              registration_approved = ?,
              application_rejection_reason = CASE WHEN ? = 1 THEN NULL ELSE application_rejection_reason END,
              updated_at = ?
          WHERE user_id = ?
            AND updated_at = ?
            AND (registration_approved=1 OR ?=0 OR NOT EXISTS(SELECT 1 FROM discord_requirement WHERE user_id=volunteer_status.user_id)
              OR EXISTS(SELECT 1 FROM profile p /* JOIN discord_link d ON d.user_id=p.user_id */
                WHERE p.user_id=volunteer_status.user_id AND p.naloxone_completed_at IS NOT NULL
                  /* AND d.completed_at IS NOT NULL AND d.member_verified_at IS NOT NULL */))
            AND ${writePermission(true)}
            AND (NOT EXISTS(SELECT 1 FROM user WHERE id=volunteer_status.user_id AND role='organizer')
              OR ${accessManagerSql})`,
        )
        .bind(
          Number(active),
          Number(applicationApproved),
          Number(applicationApproved),
          now,
          userId,
          version,
          Number(applicationApproved),
          ...permissionValues(actor),
          actor.id,
        ),
      db
        .prepare(
          `INSERT INTO audit_log (id, actor_id, subject_id, action, changed_fields, created_at)
          SELECT ?, ?, ?, ?, ?, ?
          WHERE changes() = 1`,
        )
        .bind(
          operation,
          actor.id,
          userId,
          fields.includes("applicationApproved")
            ? "approval_changed"
            : "active_changed",
          JSON.stringify(fields),
          now,
        ),
      // Only queue opted-in mail, before cancellation loses the original roster.
      db
        .prepare(
          `INSERT INTO event_notification (id, operation_id, user_id, subject, body, created_at, delivery_to)
          SELECT lower(hex(randomblob(16))), ?, s.user_id,
            coalesce(json_extract(dated.value, '$.subject'), ?),
            coalesce(json_extract(dated.value, '$.text'), ?), ?, u.email
          FROM signup s
          JOIN event e ON e.id = s.event_id
          JOIN user u ON u.id=s.user_id AND u.email_verified=1
          LEFT JOIN json_each(?) dated ON dated.key = e.id
          WHERE s.user_id = ?
            AND s.status = 'confirmed'
            AND e.starts_at > ?
            AND (? = 0 OR (? = 0 AND EXISTS(SELECT 1 FROM user WHERE id = s.user_id AND role != 'organizer')))
            AND EXISTS(SELECT 1 FROM audit_log WHERE id = ?)
            AND ? = 1`,
        )
        .bind(
          operation,
          accessRegistrationCancelledTemplate.subject,
          accessRegistrationCancelledTemplate.text,
          now,
          cancellations,
          userId,
          now,
          Number(active),
          Number(applicationApproved),
          operation,
          Number(notify),
        ),
      db
        .prepare(
          `UPDATE signup
          SET status = 'cancelled', updated_at = ?
          WHERE user_id = ?
            AND status = 'confirmed'
            AND event_id IN(
              SELECT e.id FROM event e
              WHERE e.starts_at > ? AND (? = 0 OR (? = 0 AND EXISTS(SELECT 1 FROM user WHERE id = signup.user_id AND role != 'organizer')))
            )
            AND EXISTS(SELECT 1 FROM audit_log WHERE id = ?)`,
        )
        .bind(
          now,
          userId,
          now,
          Number(active),
          Number(applicationApproved),
          operation,
        ),
      db
        .prepare(
          `INSERT INTO event_notification (id, operation_id, user_id, subject, body, action, created_at, delivery_to)
          SELECT ?, ?, ?, ?, ?, ?, ?, email FROM user
          WHERE id=? AND email_verified=1 AND EXISTS(SELECT 1 FROM audit_log WHERE id = ?) AND ? = 1`,
        )
        .bind(
          crypto.randomUUID(),
          operation,
          userId,
          email.subject,
          email.text,
          emailButtonValue(email.action),
          now,
          userId,
          operation,
          Number(notify),
        ),
      // The organization inbox hears of every approval, whatever the choice
      // about emailing the volunteer.
      db
        .prepare(
          `INSERT INTO event_notification (id, operation_id, user_id, subject, body, action, created_at, delivery_to)
          SELECT ?, ?, ?, ?, ?, ?, ?, ?
          WHERE EXISTS(SELECT 1 FROM audit_log WHERE id = ?) AND ? = 1`,
        )
        .bind(
          crypto.randomUUID(),
          operation,
          userId,
          notice?.subject ?? "",
          notice?.text ?? "",
          emailButtonValue(notice?.action),
          now,
          contactEmail,
          operation,
          Number(Boolean(notice)),
        ),
    ]);
    if (!results[0].meta.changes)
      throw new RequestError(
        409,
        "This volunteer's status changed. Reload before saving.",
      );
    return {
      operation,
      message: "Volunteer access saved.",
      staffNotified: Boolean(notice),
    };
  } catch (error) {
    return databaseWriteError(error);
  }
}

export const rejectionSchema = z.strictObject({
  userId: z.string().min(1).max(200),
  version: z.number().int().nonnegative(),
  reason: z.string().trim().min(1).max(2000),
});

/** Save the decision, audit, and required applicant email in one guarded batch. */
export async function rejectApplication(
  db: Env["DB"],
  actor: Actor,
  input: unknown,
) {
  requireOrganizer(actor);
  const parsed = rejectionSchema.safeParse(input);
  if (!parsed.success)
    throw new RequestError(
      400,
      "Provide a rejection reason of up to 2,000 characters.",
    );
  const { userId, version, reason } = parsed.data;
  const operation = crypto.randomUUID();
  const now = Math.max(Date.now(), version + 1);
  const email = applicationRejectedEmail(reason);
  try {
    const results = await db.batch([
      db
        .prepare(
          `UPDATE volunteer_status SET application_rejection_reason=?, updated_at=?
        WHERE user_id=? AND updated_at=? AND registration_approved=0
          AND application_rejection_reason IS NULL
          AND EXISTS (SELECT 1 FROM profile p JOIN user u ON u.id=p.user_id
            WHERE p.user_id=volunteer_status.user_id AND u.deleted_at IS NULL AND u.email_verified=1
              AND ${applicationReadyForReviewSql})
          AND ${writePermission(true)}`,
        )
        .bind(reason, now, userId, version, ...permissionValues(actor)),
      db
        .prepare(
          `INSERT INTO audit_log (id, actor_id, subject_id, action, changed_fields, created_at)
        SELECT ?, ?, ?, 'application_rejected', '["applicationRejectionReason"]', ?
        WHERE changes()=1`,
        )
        .bind(operation, actor.id, userId, now),
      db
        .prepare(
          `INSERT INTO event_notification (id, operation_id, user_id, subject, body, action, created_at, delivery_to)
        SELECT ?, ?, id, ?, ?, ?, ?, email FROM user
        WHERE id=? AND EXISTS (SELECT 1 FROM audit_log WHERE id=?)`,
        )
        .bind(
          crypto.randomUUID(),
          operation,
          email.subject,
          email.text,
          emailButtonValue(email.action),
          now,
          userId,
          operation,
        ),
    ]);
    if (!results[0].meta.changes)
      throw new RequestError(
        409,
        "The application or your access changed. Reload before reviewing.",
      );
    return { operation, message: "Application rejected." };
  } catch (error) {
    return databaseWriteError(error);
  }
}

/** Set every role someone holds. `previous` is what the director was shown, so a
 * stale page cannot undo another director's change. */
export async function setRoles(
  db: Env["DB"],
  actor: Actor,
  userId: string,
  roles: AccountRoles,
  notify = false,
  previous?: AccountRoles,
) {
  requireOrganizer(actor);
  const target = await db
    .prepare(
      `SELECT u.role, u.developer_label AS developerLabel, u.director_label AS directorLabel,
        u.team_lead AS teamLead, u.operations, u.email_verified AS verified, v.active, v.registration_approved AS applicationApproved
      FROM user u
      JOIN profile p ON p.user_id = u.id
      JOIN volunteer_status v ON v.user_id = u.id
      WHERE u.id = ?`,
    )
    .bind(userId)
    .first<{
      role: "volunteer" | "organizer";
      developerLabel: number;
      directorLabel: number;
      teamLead: number;
      operations: number;
      verified: number;
      active: number;
      applicationApproved: number;
    }>();
  if (!target) throw new RequestError(404, "Volunteer applicant not found.");
  const held = heldRoles(target);
  const changed = accountRoleKeys.filter((key) => roles[key] !== held[key]);
  if (previous && accountRoleKeys.some((key) => previous[key] !== held[key]))
    throw new RequestError(
      409,
      "This account's role changed. Reload the page.",
    );
  if (!changed.length)
    return { operation: crypto.randomUUID(), message: "Role is unchanged." };
  const changesAccess = hasFullAccess(held) || hasFullAccess(roles);
  if (changesAccess) await requireAccessManager(db, actor);
  const role = hasFullAccess(roles) ? "organizer" : "volunteer";
  if (
    role === "organizer" &&
    target.role !== role &&
    (!target.verified || !target.active || !target.applicationApproved)
  )
    throw new RequestError(
      409,
      "New directors and developers need a verified email and an active, approved application first.",
    );
  if (
    !target.applicationApproved &&
    changed.some(
      (key) => roles[key] && ["teamLead", "operations"].includes(key),
    )
  )
    throw new RequestError(409, "Approve this volunteer's application first.");
  const email = rolesChangedEmail(held, roles);
  const operation = crypto.randomUUID();
  const now = Date.now();
  try {
    const results = await db.batch([
      db
        .prepare(
          `UPDATE user
          SET role = ?, developer_label = ?, director_label = ?, team_lead = ?, operations = ?, updated_at = ?
          WHERE id = ? AND deleted_at IS NULL
            AND role = ? AND developer_label = ? AND director_label = ? AND team_lead = ? AND operations = ?
            AND ${writePermission(true)}
            AND (? = 0 OR ${accessManagerSql})
            AND (role = ? OR ? = 'volunteer' OR (email_verified = 1 AND EXISTS(
              SELECT 1 FROM volunteer_status WHERE user_id = ? AND active = 1 AND registration_approved = 1
            )))`,
        )
        .bind(
          role,
          Number(roles.developer),
          Number(roles.developer && roles.director),
          Number(roles.teamLead),
          Number(roles.operations),
          now,
          userId,
          target.role,
          target.developerLabel,
          target.directorLabel,
          target.teamLead,
          target.operations,
          ...permissionValues(actor),
          Number(changesAccess),
          actor.id,
          role,
          role,
          userId,
        ),
      db
        .prepare(
          `INSERT INTO audit_log (id, actor_id, subject_id, action, changed_fields, created_at)
          SELECT ?, ?, ?, 'role_changed', ?, ?
          WHERE changes() = 1`,
        )
        .bind(operation, actor.id, userId, JSON.stringify(changed), now),
      db
        .prepare(
          `INSERT INTO event_notification (id, operation_id, user_id, subject, body, action, created_at, delivery_to)
          SELECT ?, ?, ?, ?, ?, ?, ?, email FROM user
          WHERE id=? AND email_verified=1 AND EXISTS(SELECT 1 FROM audit_log WHERE id = ?) AND ? = 1`,
        )
        .bind(
          crypto.randomUUID(),
          operation,
          userId,
          email.subject,
          email.text,
          emailButtonValue(email.action),
          now,
          userId,
          operation,
          Number(notify),
        ),
    ]);
    if (!results[0].meta.changes)
      throw new RequestError(
        409,
        "This account's role changed. Reload the page.",
      );
    return {
      operation,
      message: "Role saved.",
    };
  } catch (error) {
    return databaseWriteError(error);
  }
}

/** The single choice sent by pages opened before a release, and by changes
 * already waiting to be undone. Keeps the roles it cannot name. */
export async function setRole(
  db: Env["DB"],
  actor: Actor,
  userId: string,
  label: "volunteer" | "organizer" | "developer",
  notify = false,
) {
  requireOrganizer(actor);
  const current = await db
    .prepare("SELECT team_lead AS teamLead, operations FROM user WHERE id = ?")
    .bind(userId)
    .first<{ teamLead: number; operations: number }>();
  return setRoles(
    db,
    actor,
    userId,
    {
      director: label === "organizer",
      developer: label === "developer",
      teamLead: Boolean(current?.teamLead),
      operations: Boolean(current?.operations),
    },
    notify,
  );
}
