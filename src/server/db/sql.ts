// SQLite's statement-time clock, converted from Julian days to Unix milliseconds.
// 2440587.5 is the Unix epoch in Julian days; 86400000 is milliseconds per day.
// Round away Julian-day floating-point drift so start-boundary comparisons use
// the same integer milliseconds as event timestamps (not a fraction before it).
export const nowMsSql =
  "CAST(round((julianday('now') - 2440587.5) * 86400000) AS INTEGER)";

// Match isApplicationReadyForReview; Discord linking is temporarily disabled.
export const applicationReadyForReviewSql =
  "(p.registered_at IS NOT NULL AND p.naloxone_completed_at IS NOT NULL)";

// Preserve labels on historical revision requests.
export const latestReviewSql = (
  column: "decision" | "reapply_at",
  user: "v.user_id" | "profile.user_id",
) =>
  `(SELECT r.${column} FROM application_review r WHERE r.user_id=${user} ORDER BY r.reviewed_at DESC LIMIT 1)`;
export const revisionsRequestedSql = `(v.application_rejection_reason IS NOT NULL AND ${latestReviewSql("decision", "v.user_id")} IS 'revise')`;

// Match applicationStatus: decisions take precedence over applicant milestones.
export const applicationStatusSql = `CASE
  WHEN v.registration_approved = 1 THEN 'approved'
  WHEN ${revisionsRequestedSql} THEN 'in-progress'
  WHEN coalesce(v.application_rejection_reason, '') <> '' THEN 'rejected'
  WHEN ${applicationReadyForReviewSql} THEN 'awaiting'
  ELSE 'in-progress' END`;

// Backend-owned aliases only. Null preserves deployed orientation events while
// allowing an explicit override on both standalone and recurring patrols.
export const includesOrientationSql = (alias = "e") =>
  `coalesce(${alias}.includes_orientation, ${alias}.type = 'orientation')`;

// Manual patrol approval determines progression; attendance is historical only.
export const newVolunteerSql = (userId: string) => `NOT EXISTS (
  SELECT 1 FROM volunteer_status nv WHERE nv.user_id = ${userId} AND nv.patrol_approved = 1
)`;

// A blank expiry is valid only for a described Other credential.
export const verifiedCredentialSql = (alias: string, at = nowMsSql) =>
  `(coalesce(${alias}.medic_verified_until,0)>${at})`;
// Eligibility: verified by an organizer, or still inside the launch grace period.
export const currentCredentialSql = (alias: string, at = nowMsSql) =>
  `(max(coalesce(${alias}.medic_verified_until,0),coalesce(${alias}.medic_grace_until,0))>${at})`;
export const submittedCredentialSql = (alias: string, at = nowMsSql) => `(
  ${alias}.medical_certification_issued IS NOT NULL
  AND json_array_length(${alias}.medical_certifications)=1
  AND (coalesce(${alias}.medical_certification_until,0) > ${at} OR
    (${alias}.medical_certification_expiry IS NULL AND json_extract(${alias}.medical_certifications,'$[0]')='other' AND length(trim(${alias}.training_experience))>0))
)`;
export const patrolCredentialTime = `max(${nowMsSql},e.starts_at)`;
// Use the authoritative approvals and medic team, never orientation attendance.
export const approvedMedicSql = (userId: string, at = nowMsSql) => `EXISTS (
  SELECT 1 FROM profile mp JOIN volunteer_status mv ON mv.user_id = mp.user_id
  WHERE mp.user_id = ${userId} AND mv.registration_approved = 1 AND mv.patrol_approved = 1
    AND ${currentCredentialSql("mp", at)}
    AND EXISTS (SELECT 1 FROM json_each(mp.teams) WHERE value = 'medic')
)`;

// Presentation only: approved applicants who selected the medic team get a plus.
// Unlike approvedMedicSql, this does not grant eligibility or satisfy reservations.
export const medicMarkSql = (userId: string, at = nowMsSql) => `EXISTS (
  SELECT 1 FROM profile mp JOIN volunteer_status mv ON mv.user_id = mp.user_id
  WHERE mp.user_id = ${userId} AND mv.registration_approved = 1
    AND ${currentCredentialSql("mp", at)}
    AND EXISTS (SELECT 1 FROM json_each(mp.teams) WHERE value = 'medic')
)`;

export const attendeeCategorySql = (userId: string, at = nowMsSql) =>
  `CASE WHEN ${newVolunteerSql(userId)} THEN 'new-volunteer'
    WHEN ${approvedMedicSql(userId, at)} THEN 'medic' ELSE 'outreach-volunteer' END`;

// Manual attendees have event-local roles, not accounts or account approvals.
export const signupNewVolunteerSql = (alias = "s") =>
  `(CASE WHEN ${alias}.user_id IS NULL THEN ${alias}.manual_new ELSE ${newVolunteerSql(`${alias}.user_id`)} END)`;
export const signupMedicSql = (alias = "s") =>
  `(CASE WHEN ${alias}.user_id IS NULL THEN ${alias}.manual_medic = 1 AND ${alias}.manual_new = 0 ELSE ${approvedMedicSql(`${alias}.user_id`, patrolCredentialTime)} END)`;
export const signupMedicMarkSql = (alias = "s") =>
  `(CASE WHEN ${alias}.user_id IS NULL THEN ${alias}.manual_medic ELSE ${medicMarkSql(`${alias}.user_id`, patrolCredentialTime)} END)`;
export const signupCategorySql = (alias = "s") =>
  `CASE WHEN ${signupNewVolunteerSql(alias)} THEN 'new-volunteer'
    WHEN ${signupMedicSql(alias)} THEN 'medic' ELSE 'outreach-volunteer' END`;

// Keep full names available for directory searches, not standard display.
export const profileFullNameSql = `trim(coalesce(p.first_name, '') || ' ' ||
  CASE WHEN coalesce(p.middle_names, '') <> '' THEN p.middle_names || ' ' ELSE '' END ||
  coalesce(p.last_name, ''))`;

// Match personDisplayName, including JS trim/whitespace and Unicode code points.
const nameWhitespace = [
  9, 10, 11, 12, 13, 32, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197, 8198,
  8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288, 65279,
];
const trimNameSql = (value: string) =>
  `trim(coalesce(${value}, ''), char(${nameWhitespace.join(",")}))`;

/** Backend-owned expressions only. Legacy combined names are a last resort. */
export function personDisplayNameSql({
  firstName = "NULL",
  lastName = "NULL",
  preferredName = "NULL",
  legacyName = "''",
}: {
  firstName?: string;
  lastName?: string;
  preferredName?: string;
  legacyName?: string;
}) {
  const legacyWords = nameWhitespace
    .filter((code) => code !== 32)
    .reduce(
      (sql, code) => `replace(${sql}, char(${code}), ' ')`,
      "display_legacy",
    );
  return `(WITH display_parts AS (
    SELECT coalesce(nullif(${trimNameSql(preferredName)}, ''), ${trimNameSql(firstName)}) AS display_given,
      ${trimNameSql(lastName)} AS display_surname, ${trimNameSql(legacyName)} AS display_legacy
  ), display_words AS (
    SELECT value, key FROM display_parts,
      json_each('[' || replace(json_quote(${legacyWords}), ' ', '","') || ']')
    WHERE value <> ''
  ) SELECT CASE WHEN display_given <> '' OR display_surname <> '' THEN
      display_given || CASE WHEN display_given <> '' AND display_surname <> '' THEN ' ' ELSE '' END ||
      CASE WHEN display_surname <> '' THEN substr(display_surname, 1, 1) || '.' ELSE '' END
    ELSE coalesce((SELECT value FROM display_words ORDER BY key LIMIT 1), '') ||
      CASE WHEN (SELECT count(*) FROM display_words) > 1 THEN
        ' ' || substr((SELECT value FROM display_words ORDER BY key DESC LIMIT 1), 1, 1) || '.'
      ELSE '' END
    END FROM display_parts)`;
}

export const profileDisplayNameSql = personDisplayNameSql({
  firstName: "p.first_name",
  lastName: "p.last_name",
  preferredName: "p.preferred_name",
  legacyName: "u.name",
});
