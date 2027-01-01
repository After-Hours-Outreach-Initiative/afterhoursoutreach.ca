import { z } from "zod";
import { defaultVestStock, maxVests, type VestStock } from "../../data/vests";
import { RequestError } from "../http";
import {
  permissionValues,
  requireOrganizer,
  requireVolunteer,
  writePermission,
  type Actor,
} from "./access";
import { profileDisplayNameSql } from "./sql";

// `volunteer_status.own_vest` is set by directors and shown only to them and to
// a patrol's team leads. `vest_interest_at` is when a volunteer asked about
// buying one. Neither changes `updated_at`, which versions access decisions.

export const vestSchema = z.strictObject({
  userId: z.string().min(1).max(200),
  change: z.enum(["own", "none", "clear-interest"]),
});

/** Directors record who has their own vest, or clear someone's interest. */
export async function setVest(db: Env["DB"], actor: Actor, input: unknown) {
  requireOrganizer(actor);
  const parsed = vestSchema.safeParse(input);
  if (!parsed.success) throw new RequestError(400, "Choose a volunteer.");
  const { userId, change } = parsed.data;
  // Having a vest also ends any interest in buying one.
  const [assignments, changed, field] = {
    own: ["own_vest = 1, vest_interest_at = NULL", "own_vest = 0", "ownVest"],
    none: ["own_vest = 0", "own_vest = 1", "ownVest"],
    "clear-interest": [
      "vest_interest_at = NULL",
      "vest_interest_at IS NOT NULL",
      "vestInterest",
    ],
  }[change];
  const operation = crypto.randomUUID();
  const [, , allowed] = await db.batch([
    db
      .prepare(
        `UPDATE volunteer_status SET ${assignments}
        WHERE user_id = ? AND registration_approved = 1 AND ${changed}
          AND EXISTS (SELECT 1 FROM user WHERE id = ? AND deleted_at IS NULL)
          AND ${writePermission(true)}`,
      )
      .bind(userId, userId, ...permissionValues(actor)),
    db
      .prepare(
        `INSERT INTO audit_log (id, actor_id, subject_id, action, changed_fields, created_at)
        SELECT ?, ?, ?, 'profile_updated', ?, ? WHERE changes() = 1`,
      )
      .bind(operation, actor.id, userId, JSON.stringify([field]), Date.now()),
    db
      .prepare(
        `SELECT 1 FROM volunteer_status v JOIN user u ON u.id = v.user_id
        WHERE v.user_id = ? AND v.registration_approved = 1
          AND u.deleted_at IS NULL AND ${writePermission(true)}`,
      )
      .bind(userId, ...permissionValues(actor)),
  ]);
  if (!allowed.results.length)
    throw new RequestError(
      409,
      "This volunteer or your access changed. Reload before saving.",
    );
  return { operation, message: "Vest saved." };
}

export const spareVestsSql = `coalesce((SELECT spare FROM vest_stock WHERE id = 1), ${defaultVestStock.spare})`;

export async function loadVestStock(db: Env["DB"]) {
  return (
    (await db
      .prepare("SELECT spare, for_sale AS forSale FROM vest_stock WHERE id = 1")
      .first<VestStock>()) ?? defaultVestStock
  );
}

const vestCount = z.number().int().min(0).max(maxVests);
export const vestStockSchema = z.strictObject({
  spare: vestCount,
  forSale: vestCount,
});

export async function setVestStock(
  db: Env["DB"],
  actor: Actor,
  input: unknown,
) {
  requireOrganizer(actor);
  const parsed = vestStockSchema.safeParse(input);
  if (!parsed.success)
    throw new RequestError(400, `Enter numbers from 0 to ${maxVests}.`);
  const { spare, forSale } = parsed.data;
  const saved = await db
    .prepare(
      `INSERT INTO vest_stock (id, spare, for_sale, updated_at)
      SELECT 1, ?, ?, ? WHERE ${writePermission(true)}
      ON CONFLICT (id) DO UPDATE SET spare = excluded.spare,
        for_sale = excluded.for_sale, updated_at = excluded.updated_at`,
    )
    .bind(spare, forSale, Date.now(), ...permissionValues(actor))
    .run();
  if (!saved.meta.changes)
    throw new RequestError(403, "Your access changed. Sign in again.");
  return { message: "Vests saved." };
}

export const vestInterestSchema = z.strictObject({
  userId: z.string().min(1).max(200),
  interested: z.boolean(),
});

/** Volunteers say they'd like to buy a vest, or take that back. Not an order. */
export async function setVestInterest(
  db: Env["DB"],
  actor: Actor,
  input: unknown,
) {
  requireVolunteer(actor);
  const parsed = vestInterestSchema.safeParse(input);
  if (!parsed.success)
    throw new RequestError(400, "Check your answer and try again.");
  if (parsed.data.userId !== actor.id)
    throw new RequestError(
      403,
      "Your account changed. Reload before continuing.",
    );
  const { interested } = parsed.data;
  const now = Date.now();
  const [, , current] = await db.batch([
    // Keeps the first date when the same answer is sent twice.
    db
      .prepare(
        `UPDATE volunteer_status SET vest_interest_at = ?
        WHERE user_id = ? AND own_vest = 0
          AND vest_interest_at IS ${interested ? "NULL" : "NOT NULL"}
          AND ${writePermission()}`,
      )
      .bind(interested ? now : null, actor.id, ...permissionValues(actor)),
    db
      .prepare(
        `INSERT INTO audit_log (id, actor_id, subject_id, action, changed_fields, created_at)
        SELECT ?, ?, ?, 'profile_updated', '["vestInterest"]', ? WHERE changes() = 1`,
      )
      .bind(crypto.randomUUID(), actor.id, actor.id, now),
    db
      .prepare(
        `SELECT vest_interest_at AS interestedAt FROM volunteer_status
        WHERE user_id = ? AND ${writePermission()}`,
      )
      .bind(actor.id, ...permissionValues(actor)),
  ]);
  const row = current.results[0] as { interestedAt: number | null } | undefined;
  if (!row || (row.interestedAt !== null) !== interested)
    throw new RequestError(409, "Your account changed. Reload and try again.");
  return row;
}

/** Whether to offer someone a vest, and when they said they wanted one. */
export async function loadVestInterest(db: Env["DB"], userId: string) {
  const row = await db
    .prepare(
      `SELECT vest_interest_at AS interestedAt FROM volunteer_status
      WHERE user_id = ? AND active = 1 AND registration_approved = 1 AND own_vest = 0`,
    )
    .bind(userId)
    .first<{ interestedAt: number | null }>();
  return row ?? null;
}

export interface VestInterestRow {
  id: string;
  name: string;
  interestedAt: number;
}

/** Everyone waiting for a bulk order, first asked first. */
export async function listVestInterest(db: Env["DB"], actor: Actor) {
  requireOrganizer(actor);
  const { results } = await db
    .prepare(
      `SELECT u.id, ${profileDisplayNameSql} AS name, v.vest_interest_at AS interestedAt
      FROM volunteer_status v JOIN user u ON u.id = v.user_id
      JOIN profile p ON p.user_id = v.user_id
      WHERE v.vest_interest_at IS NOT NULL AND v.own_vest = 0 AND v.active = 1
        AND v.registration_approved = 1 AND u.deleted_at IS NULL
      ORDER BY v.vest_interest_at, u.id`,
    )
    .all<VestInterestRow>();
  return results;
}
