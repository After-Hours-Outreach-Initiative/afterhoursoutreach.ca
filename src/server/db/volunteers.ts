import { medicTeam, reviewer, snapshot, canReview } from "./medic-review";
import { submittedCredentialSql } from "./sql";
import { z } from "zod";
import {
  accessRegistrationCancelledEmail,
  accessRegistrationCancelledTemplate,
  applicationApprovedNoticeEmail,
  applicationRejectedEmail,
  roleChangedEmail,
  volunteerAccessEmail,
} from "../../data/email-templates";
import { contactEmail } from "../../data/site";
import { emailTextSql } from "./email-text";
import { emailButtonValue } from "./notifications";
import {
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
  revisionsRequestedSql,
  currentCredentialSql,
  applicationStatusSql,
  attendeeCategorySql,
  includesOrientationSql,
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
  credentialActive?: number;
  id: string;
  name: string;
  role: "volunteer" | "organizer";
  developerLabel?: number;
  teamLead?: number;
  active: number;
  applicationApproved: number;
  applicationReadyForReview: number;
  applicationRejectionReason: string | null;
  patrolApproved: number;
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
         WHERE u.deleted_at IS NULL AND ((${applicationStatusSql}) = 'awaiting' OR
         (v.registration_approved=1 AND v.active=1 AND ${medicTeam} AND ${reviewer}
           AND EXISTS (SELECT 1 FROM medic_review r WHERE r.id=p.medic_review_id AND r.decision='pending')))`,
      )
      .bind(actor.id)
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
    ? `((CASE WHEN v.registration_approved=1 THEN ${currentCredentialSql("p")} ELSE ${submittedCredentialSql("p")} END) AND EXISTS (SELECT 1 FROM json_each(p.teams) WHERE value = 'medic'))`
    : medicMarkSql("u.id");
  // Completion dates the last applicant prerequisite, not account creation,
  // organizer approval, or patrol signup. SQLite max keeps missing steps null.
  const applicationCompletedAtSql =
    "max(coalesce(unixepoch(json_extract(p.revised_application, '$.submittedAt')) * 1000,p.registered_at), p.naloxone_completed_at)";
  const { results: allRows } = await db
    .prepare(
      `SELECT u.id, ${profileDisplayNameSql} AS name, (CASE WHEN v.registration_approved=0 THEN ${submittedCredentialSql("p")} ELSE ${currentCredentialSql("p")} END) AS credentialActive,
         ${profileDisplayNameSql} || ' ' || ${profileFullNameSql} AS searchName,
         ${applicationStatusSql} AS status, ${revisionsRequestedSql} AS revisionRequested, p.revised_application IS NOT NULL AS resubmitted, u.role, u.developer_label AS developerLabel, u.team_lead AS teamLead, u.two_factor_enabled AS twoFactorEnabled,
        v.active, v.registration_approved AS applicationApproved, v.application_rejection_reason AS applicationRejectionReason, v.patrol_approved AS patrolApproved, v.updated_at AS updatedAt,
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
      `SELECT u.id, ${profileDisplayNameSql} AS name, ${currentCredentialSql("p")} AS credentialActive, u.role, u.developer_label AS developerLabel, u.team_lead AS teamLead, u.two_factor_enabled AS twoFactorEnabled,
        v.active, v.registration_approved AS applicationApproved, v.application_rejection_reason AS applicationRejectionReason, v.patrol_approved AS patrolApproved, v.updated_at AS updatedAt,
        ${applicationReadyForReviewSql} AS applicationReadyForReview
      FROM user u JOIN profile p ON p.user_id=u.id
      JOIN volunteer_status v ON v.user_id=u.id WHERE u.id=? AND u.deleted_at IS NULL`,
    )
    .bind(userId)
    .first<VolunteerRow>();
}

export interface VolunteerOrientation {
  eventId: string;
  startsAt: number;
  meetingPoint: string;
}

export interface VolunteerPatrolAccessChange {
  id: string;
  /** Historical attribution can outlive the organizer's viewable profile. */
  profileId: string | null;
  name: string;
  changedAt: number;
}

/** Prefer the next booked orientation, otherwise the latest started orientation. */
export function findVolunteerOrientation(
  db: Env["DB"],
  actor: Actor,
  userId: string,
) {
  requireOrganizer(actor);
  return db
    .prepare(
      `SELECT e.id AS eventId, e.starts_at AS startsAt, e.meeting_point AS meetingPoint
       FROM event e JOIN signup s ON s.event_id=e.id
       WHERE s.user_id=? AND s.status='confirmed' AND e.cancelled_at IS NULL
         AND ${includesOrientationSql()}
       ORDER BY e.starts_at > ${nowMsSql} DESC,
         CASE WHEN e.starts_at > ${nowMsSql} THEN e.starts_at ELSE -e.starts_at END, e.id
       LIMIT 1`,
    )
    .bind(userId)
    .first<VolunteerOrientation>();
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
        `SELECT p.updated_at AS profileVersion,coalesce(first_name, '') AS firstName, coalesce(middle_names, '') AS middleNames,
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
          coalesce(medical_certification_issued, '') AS certificationIssued,
          coalesce(medical_certification_expiry, '') AS certificationExpiry,
          coalesce(medical_conditions, '') AS medicalConditions,
          u.email, p.registered_at AS submittedAt,
          p.code_of_conduct_version AS codeOfConductVersion,
          p.code_of_conduct_accepted_at AS codeOfConductAcceptedAt,
          p.naloxone_completed_at AS naloxoneCompletedAt,
          coalesce(p.revised_application,p.submitted_application) AS submission
        FROM profile p JOIN user u ON u.id = p.user_id
        WHERE p.user_id = ? AND u.deleted_at IS NULL AND EXISTS(SELECT 1 FROM audit_log WHERE id = ?)`,
      )
      .bind(userId, accessId),
    // approved_by belongs to patrol approval. The latest application-status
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
    // Revocation clears approved_by/approved_at, so use the latest patrol-specific
    // audit. Retain attribution for older approvals recorded only on the status.
    db
      .prepare(
        `SELECT organizer.id, ${personDisplayNameSql({
          firstName: "organizer_profile.first_name",
          lastName: "organizer_profile.last_name",
          preferredName: "organizer_profile.preferred_name",
          legacyName: "organizer.name",
        })} AS name,
           CASE WHEN organizer.deleted_at IS NULL AND EXISTS (
             SELECT 1 FROM volunteer_status WHERE user_id=organizer.id
           ) THEN organizer_profile.user_id END AS profileId,
           change.changedAt
        FROM (
          SELECT actor_id, created_at AS changedAt, rowid AS sequence FROM audit_log
          WHERE subject_id=? AND action='approval_changed'
            AND EXISTS (SELECT 1 FROM json_each(changed_fields) WHERE value='patrolApproved')
          UNION ALL
          SELECT approved_by, approved_at, 0 FROM volunteer_status
          WHERE user_id=? AND patrol_approved=1
            AND approved_by IS NOT NULL AND approved_at IS NOT NULL
        ) change
        JOIN user organizer ON organizer.id=change.actor_id
        LEFT JOIN profile organizer_profile ON organizer_profile.user_id=organizer.id
        WHERE EXISTS (SELECT 1 FROM audit_log WHERE id=?)
        ORDER BY change.changedAt DESC, change.sequence DESC LIMIT 1`,
      )
      .bind(userId, userId, accessId),
    db
      .prepare(
        `SELECT decision, feedback, reviewed_at AS reviewedAt, reapply_at AS reapplyAt, submission
      FROM application_review WHERE user_id=? AND EXISTS (SELECT 1 FROM audit_log WHERE id=?)
      ORDER BY reviewed_at DESC`,
      )
      .bind(userId, accessId),
  ]);
  if (!results[0].meta.changes)
    throw new RequestError(
      403,
      "Organizer authorization changed. Sign in again.",
    );
  const row = results[1].results[0] as
    | (Omit<
        ApplicationAnswers,
        | "teams"
        | "certifications"
        | "training"
        | "relevantExperience"
        | "heardAboutUsSources"
      > & {
        profileVersion: number;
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
    profileVersion,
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
  const patrolAccessChangedBy = results[3].results[0] as
    VolunteerPatrolAccessChange | undefined;
  const sources = row.heardAboutUsSources
    ? (JSON.parse(row.heardAboutUsSources) as string[])
    : [];
  return {
    profileVersion,
    canVerifyMedic: actor.id !== userId && (await canReview(db, actor.id)),
    reviews: (
      results[4].results as unknown as {
        decision: "revise" | "reject";
        feedback: string;
        reviewedAt: number;
        reapplyAt: number | null;
        submission: string | null;
      }[]
    ).map((review) => ({
      ...review,
      submission: review.submission
        ? (JSON.parse(review.submission) as SubmittedApplication)
        : null,
    })),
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
    patrolAccessChangedBy: patrolAccessChangedBy ?? null,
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
  medicVersion: z.number().int().optional(),
  userId: z.string().min(1).max(200),
  version: z.number().int().nonnegative(),
  active: z.boolean(),
  applicationApproved: z.boolean().optional(),
  // Accept older open organizer forms; new clients use applicationApproved.
  registrationApproved: z.boolean().optional(),
  patrolApproved: z.boolean(),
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
  const { userId, version, active, patrolApproved, notify, reason } =
    parsed.data;
  const old = await db
    .prepare(
      `SELECT v.active, v.registration_approved AS applicationApproved, v.patrol_approved AS patrolApproved,
        ${profileDisplayNameSql} AS name, ${medicTeam} AS medic
      FROM volunteer_status v
      JOIN user u ON u.id = v.user_id
      LEFT JOIN profile p ON p.user_id = v.user_id
      WHERE v.user_id = ?`,
    )
    .bind(userId)
    .first<{
      medic: number;
      active: number;
      applicationApproved: number;
      patrolApproved: number;
      name: string;
    }>();
  if (!old) throw new RequestError(404, "Volunteer not found.");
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
  const verify = Boolean(
    applicationApproved && !old.applicationApproved && old.medic,
  );
  if (verify && parsed.data.medicVersion === undefined)
    throw new RequestError(
      400,
      "Verify the Medic credential before approving this application.",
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
      old.patrolApproved !== Number(patrolApproved) && "patrolApproved",
    ] as const
  ).filter((field) => field !== false);
  if (
    reason !== undefined &&
    !(old.applicationApproved && !applicationApproved) &&
    !(old.patrolApproved && !patrolApproved)
  )
    throw new RequestError(
      400,
      "A reason can only be given when revoking an approval.",
    );
  if (!fields.length)
    return { operation: crypto.randomUUID(), message: "No access changes." };
  const email = volunteerAccessEmail(
    { active, applicationApproved, patrolApproved },
    fields,
    actor.name,
    reason,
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
      `SELECT e.id, e.starts_at AS startsAt, ${includesOrientationSql()} AS includesOrientation
      FROM signup s JOIN event e ON e.id = s.event_id
      WHERE s.user_id = ? AND s.status = 'confirmed' AND e.starts_at > ?`,
    )
    .bind(userId, now)
    .all<{ id: string; startsAt: number; includesOrientation: number }>();
  const cancellations = JSON.stringify(
    Object.fromEntries(
      upcoming.results.map((event) => [
        event.id,
        accessRegistrationCancelledEmail(
          event.startsAt,
          Boolean(event.includesOrientation),
        ),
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
              patrol_approved = ?,
              approved_by = CASE WHEN patrol_approved = ? THEN approved_by ELSE ? END,
              approved_at = CASE WHEN patrol_approved = ? THEN approved_at ELSE ? END,
              updated_at = ?
          WHERE user_id = ?
            AND updated_at = ?
            AND (registration_approved=1 OR ?=0 OR (
             application_rejection_reason IS NULL AND EXISTS(SELECT 1 FROM profile p WHERE p.user_id=volunteer_status.user_id
              AND ((?=0 AND NOT ${medicTeam}) OR (?=1 AND ${medicTeam} AND p.updated_at=? AND ${submittedCredentialSql("p")} AND ${reviewer})))))
            AND (registration_approved=1 OR ?=0 OR NOT EXISTS(SELECT 1 FROM discord_requirement WHERE user_id=volunteer_status.user_id)
              OR EXISTS(SELECT 1 FROM profile p /* JOIN discord_link d ON d.user_id=p.user_id */
                WHERE p.user_id=volunteer_status.user_id AND p.naloxone_completed_at IS NOT NULL
                  /* AND d.completed_at IS NOT NULL AND d.member_verified_at IS NOT NULL */))
            AND ${writePermission(true)}`,
        )
        .bind(
          Number(active),
          Number(applicationApproved),
          Number(applicationApproved),
          Number(patrolApproved),
          Number(patrolApproved),
          patrolApproved ? actor.id : null,
          Number(patrolApproved),
          patrolApproved ? now : null,
          now,
          userId,
          version,
          Number(applicationApproved),
          Number(verify),
          Number(verify),
          parsed.data.medicVersion ?? null,
          actor.id,
          Number(applicationApproved),
          ...permissionValues(actor),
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
          fields.includes("patrolApproved") ||
            fields.includes("applicationApproved")
            ? "approval_changed"
            : "active_changed",
          JSON.stringify(fields),
          now,
        ),
      ...(verify
        ? [
            db
              .prepare(
                `${snapshot} AND EXISTS(SELECT 1 FROM audit_log WHERE id=?)`,
              )
              .bind(
                operation,
                actor.id,
                "verified",
                null,
                now,
                userId,
                operation,
              ),
          ]
        : []),
      // Only queue opted-in mail, before cancellation loses the original roster.
      db
        .prepare(
          `INSERT INTO event_notification (id, operation_id, user_id, subject, body, created_at, delivery_to)
          SELECT lower(hex(randomblob(16))), ?, s.user_id,
            coalesce(json_extract(dated.value, '$.subject'), ?),
            coalesce(json_extract(dated.value, '$.text'), ${emailTextSql(
              accessRegistrationCancelledTemplate.text,
              {
                eventType: `CASE WHEN ${includesOrientationSql()} THEN 'Orientation + Patrol' ELSE 'Patrol' END`,
              },
            )}), ?, u.email
          FROM signup s
          JOIN event e ON e.id = s.event_id
          JOIN user u ON u.id=s.user_id AND u.email_verified=1
          LEFT JOIN json_each(?) dated ON dated.key = e.id
          WHERE s.user_id = ?
            AND s.status = 'confirmed'
            AND e.starts_at > ?
            AND (? = 0 OR (? = 0 AND EXISTS(SELECT 1 FROM user WHERE id = s.user_id AND role != 'organizer')) OR (? = 0 AND NOT ${includesOrientationSql()}))
            AND EXISTS(SELECT 1 FROM audit_log WHERE id = ?)
            AND ? = 1`,
        )
        .bind(
          operation,
          accessRegistrationCancelledTemplate.subject,
          now,
          cancellations,
          userId,
          now,
          Number(active),
          Number(applicationApproved),
          Number(patrolApproved),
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
              WHERE e.starts_at > ? AND (? = 0 OR (? = 0 AND EXISTS(SELECT 1 FROM user WHERE id = signup.user_id AND role != 'organizer')) OR (? = 0 AND NOT ${includesOrientationSql()}))
            )
            AND EXISTS(SELECT 1 FROM audit_log WHERE id = ?)`,
        )
        .bind(
          now,
          userId,
          now,
          Number(active),
          Number(applicationApproved),
          Number(patrolApproved),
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
          verify
            ? email.text + "\n\nYour Medic certification was verified."
            : email.text,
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
  // Accept older queued actions as a rejection with immediate resubmission.
  requestRevision: z.boolean().optional(),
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
    throw new RequestError(400, "Provide feedback of up to 2,000 characters.");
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
              AND (NOT ${medicTeam} OR ${reviewer}) AND ${applicationReadyForReviewSql})
          AND ${writePermission(true)}`,
        )
        .bind(
          reason,
          now,
          userId,
          version,
          actor.id,
          ...permissionValues(actor),
        ),
      db
        .prepare(
          `INSERT INTO audit_log (id, actor_id, subject_id, action, changed_fields, created_at)
        SELECT ?, ?, ?, ?, '["applicationRejectionReason"]', ?
        WHERE changes()=1`,
        )
        .bind(operation, actor.id, userId, "application_rejected", now),
      db
        .prepare(
          `INSERT INTO application_review (id,user_id,decision,feedback,reviewed_at,reapply_at,submission)
        SELECT ?,user_id,?,?,?,?,coalesce(revised_application,submitted_application)
        FROM profile WHERE user_id=? AND EXISTS(SELECT 1 FROM audit_log WHERE id=?)`,
        )
        .bind(
          operation,
          "reject",
          reason,
          now,
          now, // Existing schema requires a timestamp for rejection. Reapply immediately.
          userId,
          operation,
        ),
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
        "The application or organizer access changed. Reload before reviewing.",
      );
    return {
      operation,
      message: "Application rejected.",
    };
  } catch (error) {
    return databaseWriteError(error);
  }
}

export async function setRole(
  db: Env["DB"],
  actor: Actor,
  userId: string,
  label: "volunteer" | "organizer" | "developer",
  notify = false,
) {
  requireOrganizer(actor);
  const developer = Number(label === "developer");
  const role = label === "developer" ? "organizer" : label;
  const target = await db
    .prepare(
      `SELECT u.role, u.developer_label AS developerLabel, u.email_verified AS verified, v.active, v.registration_approved AS applicationApproved
      FROM user u
      JOIN profile p ON p.user_id = u.id
      JOIN volunteer_status v ON v.user_id = u.id
      WHERE u.id = ?`,
    )
    .bind(userId)
    .first<{
      role: string;
      developerLabel: number;
      verified: number;
      active: number;
      applicationApproved: number;
    }>();
  if (!target) throw new RequestError(404, "Volunteer applicant not found.");
  if (target.role === role && target.developerLabel === developer)
    return { operation: crypto.randomUUID(), message: "Role is unchanged." };
  const email = roleChangedEmail(label, target.role === role);
  if (
    role === "organizer" &&
    target.role !== role &&
    (!target.verified || !target.active || !target.applicationApproved)
  )
    throw new RequestError(
      409,
      "New organizers need a verified email and an active, approved application first.",
    );
  const operation = crypto.randomUUID();
  const now = Date.now();
  try {
    const results = await db.batch([
      db
        .prepare(
          `UPDATE user
          SET role = ?, developer_label = ?, updated_at = ?
          WHERE id = ?
            AND role = ? AND developer_label = ?
            AND (?=0 OR EXISTS(SELECT 1 FROM user u WHERE u.id=? AND u.developer_label=0))
            AND ${writePermission(true)}
            AND (role = ? OR ? = 'volunteer' OR (email_verified = 1 AND EXISTS(
              SELECT 1 FROM volunteer_status WHERE user_id = ? AND active = 1 AND registration_approved = 1
            )))`,
        )
        .bind(
          role,
          developer,
          now,
          userId,
          target.role,
          target.developerLabel,
          Number(label === "organizer"),
          actor.id,
          ...permissionValues(actor),
          role,
          role,
          userId,
        ),
      db
        .prepare(
          `INSERT INTO audit_log (id, actor_id, subject_id, action, changed_fields, created_at)
          SELECT ?, ?, ?, 'role_changed', '["role"]', ?
          WHERE changes() = 1`,
        )
        .bind(operation, actor.id, userId, now),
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

/** Presentation only: marks who leads patrols, without changing their access. */
export async function setTeamLead(
  db: Env["DB"],
  actor: Actor,
  userId: string,
  teamLead: boolean,
) {
  requireOrganizer(actor);
  const operation = crypto.randomUUID();
  const now = Date.now();
  try {
    const results = await db.batch([
      db
        .prepare(
          `UPDATE user SET team_lead = ?, updated_at = ?
          WHERE id = ? AND team_lead <> ? AND deleted_at IS NULL
            AND EXISTS(SELECT 1 FROM volunteer_status
              WHERE user_id = user.id AND registration_approved = 1)
            AND ${writePermission(true)}`,
        )
        .bind(
          Number(teamLead),
          now,
          userId,
          Number(teamLead),
          ...permissionValues(actor),
        ),
      db
        .prepare(
          `INSERT INTO audit_log (id, actor_id, subject_id, action, changed_fields, created_at)
          SELECT ?, ?, ?, ?, '["teamLead"]', ? WHERE changes() = 1`,
        )
        .bind(
          operation,
          actor.id,
          userId,
          teamLead ? "team_lead_added" : "team_lead_removed",
          now,
        ),
    ]);
    if (!results[0].meta.changes) {
      const current = await db
        .prepare(
          `SELECT u.team_lead AS teamLead FROM user u
          JOIN volunteer_status v ON v.user_id = u.id
          WHERE u.id = ? AND u.deleted_at IS NULL AND v.registration_approved = 1
            AND ${writePermission(true)}`,
        )
        .bind(userId, ...permissionValues(actor))
        .first<{ teamLead: number }>();
      if (current?.teamLead !== Number(teamLead))
        throw new RequestError(
          409,
          "This volunteer or your access changed. Reload the page.",
        );
    }
    return { operation, message: "Team lead saved." };
  } catch (error) {
    return databaseWriteError(error);
  }
}

export const patrolApprovalSchema = z.strictObject({
  userId: z.string().min(1).max(200),
  version: z.number().int().nonnegative(),
  eventId: z.string().min(1).max(200).optional(),
  notify: z.boolean().default(false),
});

/** Grant patrol access independently of orientation attendance. */
export async function approveForPatrols(
  db: Env["DB"],
  actor: Actor,
  input: unknown,
) {
  requireOrganizer(actor);
  const parsed = patrolApprovalSchema.safeParse(input);
  if (!parsed.success)
    throw new RequestError(
      400,
      "Check the volunteer and patrol approval details.",
    );
  const { userId, version, eventId, notify } = parsed.data;
  const operation = crypto.randomUUID();
  const now = Math.max(Date.now(), version + 1);
  const volunteer = await db
    .prepare("SELECT active FROM volunteer_status WHERE user_id=?")
    .bind(userId)
    .first<{ active: number }>();
  if (!volunteer) throw new RequestError(404, "Volunteer not found.");
  const email = volunteerAccessEmail(
    {
      active: Boolean(volunteer.active),
      applicationApproved: true,
      patrolApproved: true,
    },
    ["patrolApproved"],
  );
  try {
    const results = await db.batch([
      db
        .prepare(
          `UPDATE volunteer_status SET patrol_approved=1,
           approved_by=CASE WHEN patrol_approved=1 THEN approved_by ELSE ? END,
           approved_at=CASE WHEN patrol_approved=1 THEN approved_at ELSE ? END,
           updated_at=?
         WHERE user_id=? AND updated_at=? AND registration_approved=1
           AND EXISTS(SELECT 1 FROM user WHERE id=? AND deleted_at IS NULL)
           AND ${writePermission(true)}`,
        )
        .bind(
          actor.id,
          now,
          now,
          userId,
          version,
          userId,
          ...permissionValues(actor),
        ),
      db
        .prepare(
          `INSERT INTO audit_log (id, actor_id, subject_id, action, changed_fields, created_at)
         SELECT ?, ?, ?, 'approval_changed', '["patrolApproved"]', ? WHERE changes()=1`,
        )
        .bind(operation, actor.id, userId, now),
      db
        .prepare(
          `INSERT INTO event_notification (id, operation_id, user_id, subject, body, action, created_at, delivery_to)
         SELECT ?, ?, id, ?, ?, ?, ?, email FROM user
         WHERE id=? AND email_verified=1 AND ?=1
           AND EXISTS(SELECT 1 FROM audit_log WHERE id=?)`,
        )
        .bind(
          crypto.randomUUID(),
          operation,
          email.subject,
          email.text,
          emailButtonValue(email.action),
          now,
          userId,
          Number(notify),
          operation,
        ),
      db
        .prepare(
          `UPDATE signup SET patrol_approved_by=?, patrol_approved_at=?
          WHERE user_id=? AND event_id=? AND status='confirmed'
            AND EXISTS(SELECT 1 FROM event e WHERE e.id=signup.event_id
              AND ${includesOrientationSql()} AND e.cancelled_at IS NULL
              AND e.starts_at <= ${nowMsSql})
            AND EXISTS(SELECT 1 FROM audit_log WHERE id=?)
            AND ${writePermission(true)}`,
        )
        .bind(
          actor.id,
          now,
          userId,
          eventId ?? null,
          operation,
          ...permissionValues(actor),
        ),
    ]);
    if (!results[0].meta.changes)
      throw new RequestError(
        409,
        "The application, volunteer status, or organizer access changed. Reload before approving patrols.",
      );
    return { operation, message: "Volunteer access saved." };
  } catch (error) {
    return databaseWriteError(error);
  }
}

/** Keep the first completed view. Do not change the decision version. */
export async function markApplicationViewed(
  db: Env["DB"],
  actor: Actor,
  userId: string,
  version: number,
) {
  requireOrganizer(actor);
  const row = await db
    .prepare(
      `UPDATE volunteer_status SET application_viewed_at=coalesce(application_viewed_at,?)
 WHERE user_id=? AND user_id<>? AND updated_at=? AND active=1 AND registration_approved=0
 AND application_rejection_reason IS NULL AND EXISTS (SELECT 1 FROM profile p WHERE p.user_id=volunteer_status.user_id AND p.naloxone_completed_at IS NOT NULL)
 AND ${writePermission(true)} RETURNING application_viewed_at AS viewedAt`,
    )
    .bind(Date.now(), userId, actor.id, version, ...permissionValues(actor))
    .first<{ viewedAt: number }>();
  if (!row)
    throw new RequestError(
      409,
      "This application changed. Refresh to review it.",
    );
  return row.viewedAt;
}
