import { latestReviewSql } from "./sql";
export interface ApplicationProgress {
  submittedAt: number | null;
  naloxoneCompletedAt: number | null;
  applicationApproved: boolean;
  applicationApprovedAt: number | null;
  viewedAt?: number;
  reviewDecision?: "revise" | "reject";
  reapplyAt?: number;
  applicationRejectionReason?: string | null;
  discordRequired?: boolean;
  discordCompletedAt?: number | null;
}

/** Only the applicant's steps are prerequisites for organizer review. */
export function isApplicationReadyForReview(
  progress: Pick<
    ApplicationProgress,
    | "submittedAt"
    | "naloxoneCompletedAt"
    | "discordRequired"
    | "discordCompletedAt"
  >,
): boolean {
  return (
    progress.submittedAt !== null && progress.naloxoneCompletedAt !== null
    // Discord connection is temporarily disabled; retain recorded milestones.
    // && (!progress.discordRequired || progress.discordCompletedAt != null)
  );
}

/** Application completion is separate from orientation booking and attendance. */
export function isApplicationComplete(
  progress: Parameters<typeof isApplicationReadyForReview>[0] &
    Pick<ApplicationProgress, "applicationApproved">,
): boolean {
  return isApplicationReadyForReview(progress) && progress.applicationApproved;
}

export async function loadApplicationProgress(
  db: Env["DB"],
  userId: string,
): Promise<ApplicationProgress> {
  const row = await db
    .prepare(
      `SELECT coalesce(unixepoch(json_extract(p.revised_application, '$.submittedAt'))*1000,p.registered_at) AS submittedAt,
        p.naloxone_completed_at AS naloxoneCompletedAt,
        v.application_viewed_at AS viewedAt,
        ${latestReviewSql("decision", "v.user_id")} AS reviewDecision,
        ${latestReviewSql("reapply_at", "v.user_id")} AS reapplyAt,
        v.registration_approved AS applicationApproved,
        v.application_rejection_reason AS applicationRejectionReason,
        (p.user_id IS NULL OR EXISTS(SELECT 1 FROM discord_requirement WHERE user_id=u.id)) AS discordRequired,
        (SELECT completed_at FROM discord_link WHERE user_id=u.id) AS discordCompletedAt,
        (SELECT max(a.created_at) FROM audit_log a
          WHERE a.subject_id=u.id AND a.action='approval_changed'
          AND EXISTS (SELECT 1 FROM json_each(a.changed_fields)
            WHERE value IN ('applicationApproved', 'registrationApproved'))
        ) AS applicationApprovedAt
      FROM user u LEFT JOIN profile p ON p.user_id=u.id
      LEFT JOIN volunteer_status v ON v.user_id=u.id WHERE u.id=?`,
    )
    .bind(userId)
    .first<
      Omit<ApplicationProgress, "applicationApproved" | "discordRequired"> & {
        applicationApproved: number | null;
        discordRequired: number;
      }
    >();
  return {
    submittedAt: row?.submittedAt ?? null,
    naloxoneCompletedAt: row?.naloxoneCompletedAt ?? null,
    applicationApproved: Boolean(row?.applicationApproved),
    ...(row?.viewedAt != null ? { viewedAt: row.viewedAt } : {}),
    applicationRejectionReason: row?.applicationRejectionReason ?? null,
    ...(row?.applicationRejectionReason && row.reviewDecision
      ? {
          reviewDecision: row.reviewDecision,
          ...(row.reapplyAt != null ? { reapplyAt: row.reapplyAt } : {}),
        }
      : {}),
    discordRequired: Boolean(row?.discordRequired),
    discordCompletedAt: row?.discordCompletedAt ?? null,
    // approved_at belongs to patrol approval. Only an application-status audit
    // can date this milestone; legacy approvals without one stay undated.
    applicationApprovedAt: row?.applicationApproved
      ? (row.applicationApprovedAt ?? null)
      : null,
  };
}
