import { z } from "zod";
import { RequestError } from "../http";
import {
  permissionValues,
  requireOrganizer,
  requireVolunteer,
  writePermission,
  type Actor,
} from "./access";
import {
  currentCredentialSql,
  submittedCredentialSql,
  verifiedCredentialSql,
  profileDisplayNameSql,
} from "./sql";

export const medicTeam =
  "EXISTS(SELECT 1 FROM json_each(p.teams) WHERE value='medic')";
export const reviewer =
  "EXISTS(SELECT 1 FROM user reviewer WHERE reviewer.id=? AND reviewer.role='organizer' AND reviewer.developer_label=0 AND reviewer.deleted_at IS NULL AND reviewer.id<>p.user_id)";
export const snapshot = `INSERT INTO medic_review(id,user_id,actor_id,decision,feedback,created_at,credential,issued,expiry,description)
 SELECT ?,p.user_id,?,?,?,?,coalesce(json_extract(p.medical_certifications,'$[0]'),''),p.medical_certification_issued,p.medical_certification_expiry,
 CASE WHEN json_extract(p.medical_certifications,'$[0]')='other' THEN p.training_experience END
 FROM profile p WHERE p.user_id=?`;

export const reviewSchema = z.object({
  userId: z.string().min(1).max(200),
  version: z.number().int(),
  previous: z.string().nullable(),
  decision: z.enum(["pending", "verified", "revise", "declined", "revoked"]),
  feedback: z.string().trim().max(2000).optional(),
});
const subjects = {
  verified: "Your Medic certification was verified",
  revise: "Please update your Medic certification",
  declined: "Your Medic verification request was declined",
  revoked: "Your Medic status was revoked",
};

export async function reviewMedic(
  db: Env["DB"],
  actor: Actor,
  input: z.infer<typeof reviewSchema>,
) {
  const { userId, version, previous, decision, feedback } =
    reviewSchema.parse(input);
  const self = decision === "pending";
  if (self) {
    requireVolunteer(actor);
    if (actor.id !== userId)
      throw new RequestError(403, "Submit only your own credential.");
  } else {
    requireOrganizer(actor);
    if (actor.id === userId || !(await canReview(db, actor.id)))
      throw new RequestError(
        403,
        "A different organizer must review this credential.",
      );
    if (decision !== "verified" && !feedback)
      throw new RequestError(400, "Enter a reason or feedback.");
  }
  const operation = crypto.randomUUID(),
    now = Date.now();
  const pending =
    "EXISTS (SELECT 1 FROM medic_review r WHERE r.id=p.medic_review_id AND r.decision='pending')";
  const guard = self
    ? `NOT ${pending} AND NOT ${verifiedCredentialSql("p")} AND ${submittedCredentialSql("p")}`
    : decision === "revoked"
      ? currentCredentialSql("p")
      : `${pending} ${decision === "verified" ? "AND " + submittedCredentialSql("p") : ""}`;
  const results = await db.batch([
    db
      .prepare(
        `${snapshot} AND p.updated_at=? AND p.medic_review_id IS ? AND ${medicTeam}
 AND EXISTS(SELECT 1 FROM volunteer_status v JOIN user u ON u.id=v.user_id WHERE v.user_id=p.user_id AND v.active=1 AND v.registration_approved=1 AND u.deleted_at IS NULL)
 AND NOT EXISTS(SELECT 1 FROM pending_action_target WHERE target='user:'||p.user_id AND locked=1)
 AND ${guard} AND ${self ? "1" : reviewer} AND ${writePermission(!self)}`,
      )
      .bind(
        operation,
        actor.id,
        decision,
        self ? null : feedback || null,
        now,
        userId,
        version,
        previous,
        ...(self ? [] : [actor.id]),
        ...permissionValues(actor),
      ),
    db
      .prepare(
        "INSERT INTO audit_log (id,actor_id,subject_id,action,changed_fields,created_at) SELECT ?,?,?,'medic_reviewed',?,? WHERE changes()=1",
      )
      .bind(operation, actor.id, userId, JSON.stringify([decision]), now),
    ...(decision === "pending"
      ? []
      : [
          db
            .prepare(
              `INSERT INTO event_notification(id,operation_id,user_id,subject,body,created_at,delivery_to)
 SELECT ?,?,id,?,?,?,email FROM user WHERE id=? AND email_verified=1 AND EXISTS(SELECT 1 FROM medic_review WHERE id=?)`,
            )
            .bind(
              crypto.randomUUID(),
              operation,
              subjects[decision],
              [
                subjects[decision] + ".",
                feedback,
                decision === "revoked"
                  ? "Your regular volunteer access is unchanged."
                  : "Check your profile for your current status and next steps.",
              ]
                .filter(Boolean)
                .join("\n\n"),
              now,
              userId,
              operation,
            ),
        ]),
  ]);
  if (!results[0].meta.changes)
    throw new RequestError(
      409,
      "This credential is no longer eligible for that action. Refresh and check its current status and dates.",
    );
  return {
    operation,
    message: self ? "Submitted for verification." : "Medic decision saved.",
  };
}
export async function canReview(db: Env["DB"], id: string) {
  return Boolean(
    await db
      .prepare(
        "SELECT 1 FROM user WHERE id=? AND role='organizer' AND developer_label=0 AND deleted_at IS NULL",
      )
      .bind(id)
      .first(),
  );
}
export async function pendingMedics(db: Env["DB"], actor: Actor) {
  requireOrganizer(actor);
  if (!(await canReview(db, actor.id))) return [];
  return (
    await db
      .prepare(
        `SELECT p.user_id AS id,${profileDisplayNameSql} AS name FROM profile p JOIN user u ON u.id=p.user_id JOIN volunteer_status v ON v.user_id=p.user_id JOIN medic_review r ON r.id=p.medic_review_id WHERE r.decision='pending' AND v.active=1 AND v.registration_approved=1 AND u.deleted_at IS NULL AND ${medicTeam} AND ${reviewer} ORDER BY r.created_at`,
      )
      .bind(actor.id)
      .all<{ id: string; name: string }>()
  ).results;
}
export async function medicDetails(db: Env["DB"], id: string) {
  const [state, history] = await db.batch([
    db
      .prepare(
        `SELECT p.updated_at AS version,p.medic_review_id AS previous,p.medic_verified_expiry AS expiry,p.medic_verified_until AS untilMs,p.medic_grace_until AS graceUntil,${verifiedCredentialSql("p")} AS verified,${currentCredentialSql("p")} AS active,${submittedCredentialSql("p")} AS valid FROM profile p WHERE user_id=?`,
      )
      .bind(id),
    db
      .prepare(
        "SELECT r.*,u.name AS reviewer FROM medic_review r LEFT JOIN user u ON u.id=r.actor_id WHERE r.user_id=? ORDER BY r.rowid DESC",
      )
      .bind(id),
  ]);
  return {
    state: state.results[0] as unknown as {
      version: number;
      previous: string | null;
      expiry: string | null;
      untilMs: number | null;
      graceUntil: number | null;
      verified: number;
      active: number;
      valid: number;
    },
    history: history.results as unknown as {
      decision: string;
      credential: string;
      issued: string;
      expiry: string | null;
      description: string | null;
      feedback: string | null;
      created_at: number;
      reviewer: string;
    }[],
  };
}
