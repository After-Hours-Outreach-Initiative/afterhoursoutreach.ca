export interface ApplicationProgress {
  submittedAt: number | null;
  naloxoneCompletedAt: number | null;
  applicationApproved: boolean;
  applicationApprovedAt: number | null;
  applicationRejectionReason?: string | null;
  discordRequired?: boolean;
  discordCompletedAt?: number | null;
}

const stepsComplete = (
  progress: Pick<ApplicationProgress, "submittedAt" | "naloxoneCompletedAt">,
) => progress.submittedAt !== null && progress.naloxoneCompletedAt !== null;

/** Only the applicant's steps are prerequisites for organizer review. Discord
 * is one of them while new applicants must connect it. */
export function isApplicationReadyForReview(
  progress: Pick<
    ApplicationProgress,
    | "submittedAt"
    | "naloxoneCompletedAt"
    | "discordRequired"
    | "discordCompletedAt"
  >,
  requireDiscord: boolean,
): boolean {
  return (
    stepsComplete(progress) &&
    (!requireDiscord ||
      !progress.discordRequired ||
      progress.discordCompletedAt != null)
  );
}

/** Application completion is separate from patrol booking and attendance. It
 * controls access, so it never depends on Discord: someone approved without a
 * connection keeps their access. */
export function isApplicationComplete(
  progress: Pick<
    ApplicationProgress,
    "submittedAt" | "naloxoneCompletedAt" | "applicationApproved"
  >,
): boolean {
  return stepsComplete(progress) && progress.applicationApproved;
}

export async function loadApplicationProgress(
  db: Env["DB"],
  userId: string,
): Promise<ApplicationProgress> {
  const row = await db
    .prepare(
      `SELECT p.registered_at AS submittedAt,
        p.naloxone_completed_at AS naloxoneCompletedAt,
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
    applicationRejectionReason: row?.applicationRejectionReason ?? null,
    discordRequired: Boolean(row?.discordRequired),
    discordCompletedAt: row?.discordCompletedAt ?? null,
    // approved_at belongs to the new volunteer status. Only an application-status audit
    // can date this milestone; legacy approvals without one stay undated.
    applicationApprovedAt: row?.applicationApproved
      ? (row.applicationApprovedAt ?? null)
      : null,
  };
}
