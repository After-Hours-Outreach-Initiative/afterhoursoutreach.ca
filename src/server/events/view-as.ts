import {
  type Actor,
  type accountContext,
  requireOrganizer,
} from "../db/access";
import {
  isApplicationComplete,
  loadApplicationProgress,
} from "../db/application-progress";
import { listEvents } from "../db/events";
import { availableSignupSpots } from "../db/policy";
import { RequestError } from "../http";
import { personDisplayName } from "../../data/person-name";
import type { AttendeeCategory } from "../../data/event-roster";
import { attendeeCategorySql, medicMarkSql } from "../db/sql";

/** Volunteer types an organizer can view the website as. */
export const viewAsTypes = {
  new: { label: "New volunteer", patrolApproved: false, medic: false },
  outreach: { label: "Outreach Volunteer", patrolApproved: true, medic: false },
  medic: { label: "Medic", patrolApproved: true, medic: true },
} as const;
export type ViewAsType = keyof typeof viewAsTypes;

export interface EventViewer {
  /** The query value that selects this viewer. */
  value: string;
  label: string;
  /** Read-only stand-in for the viewer; never used for writes. */
  actor: Actor;
  /** How a specific volunteer's avatar and badges appear. */
  person?: {
    developerLabel?: number;
    directorLabel?: number;
    operations?: number;
    category: AttendeeCategory;
    medicMark: boolean;
    teamLead: boolean;
  };
  /** Medic eligibility for a type, which has no account to derive it from. */
  medicEligible?: boolean;
}

/**
 * Resolve an organizer's `viewAs` choice: a volunteer type, or `person:<id>`
 * for a specific volunteer. The result only shapes what is displayed.
 */
export async function resolveEventViewer(
  db: Env["DB"],
  organizer: Actor | null,
  value: string | null,
): Promise<EventViewer | null> {
  if (!value) return null;
  requireOrganizer(organizer);
  const base = {
    sessionId: "",
    twoFactorEnabled: false,
    twoFactorVerified: false,
    applicationSubmitted: true,
    applicationComplete: true,
    naloxoneCompleted: true,
    active: true,
    applicationApproved: true,
  };
  if (Object.hasOwn(viewAsTypes, value)) {
    const type = viewAsTypes[value as ViewAsType];
    return {
      value,
      label: type.label,
      medicEligible: type.medic,
      actor: {
        ...base,
        // No account has this ID, so the viewer has no registrations.
        id: `view-as:${value}`,
        name: type.label,
        role: "volunteer",
        patrolApproved: type.patrolApproved,
      },
    };
  }
  const id = value.startsWith("person:") ? value.slice("person:".length) : "";
  const person = id
    ? await db
        .prepare(
          `SELECT u.id, u.name, u.role, u.developer_label AS developerLabel, u.director_label AS directorLabel, u.operations, p.first_name AS firstName, p.last_name AS lastName,
            p.preferred_name AS preferredName, p.naloxone_completed_at AS naloxoneCompletedAt,
            v.active, v.registration_approved AS applicationApproved,
            v.patrol_approved AS patrolApproved,
            ${attendeeCategorySql("u.id")} AS category, ${medicMarkSql("u.id")} AS medicMark,
            u.team_lead AS teamLead
          FROM user u JOIN profile p ON p.user_id = u.id
          JOIN volunteer_status v ON v.user_id = u.id
          WHERE u.id = ? AND u.role = 'volunteer' AND u.deleted_at IS NULL`,
        )
        .bind(id)
        .first<{
          id: string;
          name: string;
          role: "volunteer" | "organizer";
          developerLabel: number;
          directorLabel: number;
          operations: number;
          firstName: string | null;
          lastName: string | null;
          preferredName: string | null;
          naloxoneCompletedAt: number | null;
          active: number;
          applicationApproved: number;
          patrolApproved: number;
          category: AttendeeCategory;
          medicMark: number;
          teamLead: number;
        }>()
    : null;
  if (!person) throw new RequestError(404, "Volunteer not found.");
  const name = personDisplayName(person, person.name);
  return {
    value,
    label: name,
    person: {
      developerLabel: person.developerLabel,
      directorLabel: person.directorLabel,
      operations: person.operations,
      category: person.category,
      medicMark: Boolean(person.medicMark),
      teamLead: Boolean(person.teamLead),
    },
    actor: {
      ...base,
      id: person.id,
      name,
      role: person.role,
      applicationComplete: isApplicationComplete(
        await loadApplicationProgress(db, person.id),
      ),
      naloxoneCompleted: person.naloxoneCompletedAt !== null,
      active: Boolean(person.active),
      applicationApproved: Boolean(person.applicationApproved),
      patrolApproved: Boolean(person.patrolApproved),
    },
  };
}

const cookieName = "ahoi-view-as";

/**
 * Remember the choice until the browser closes. Naming the session drops it on
 * sign-out or an account switch. It grants nothing: every read of it requires
 * organizer access again.
 */
export function viewAsCookie(actor: Actor, value: string | null, url: string) {
  return [
    `${cookieName}=${value ? encodeURIComponent(`${actor.sessionId} ${value}`) : ""}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    ...(new URL(url).protocol === "https:" ? ["Secure"] : []),
    ...(value ? [] : ["Max-Age=0"]),
  ].join("; ");
}

function chosenView(request: Request, actor: Actor) {
  const cookie = request.headers
    .get("cookie")
    ?.split(/;\s*/)
    .find((item) => item.startsWith(`${cookieName}=`));
  if (!cookie) return null;
  try {
    const [sessionId, value] = decodeURIComponent(
      cookie.slice(cookieName.length + 1),
    ).split(" ");
    return sessionId === actor.sessionId && value ? value : null;
  } catch {
    return null;
  }
}

/** Who the organizer making this request is viewing the website as, if anyone. */
export async function requestViewer(
  db: Env["DB"],
  request: Request,
  actor: Actor | null,
): Promise<EventViewer | null> {
  const value = actor?.role === "organizer" && chosenView(request, actor);
  if (!value) return null;
  try {
    return await resolveEventViewer(db, actor, value);
  } catch (error) {
    // The volunteer is gone, or the organizer can no longer manage anything.
    if (error instanceof RequestError) return null;
    throw error;
  }
}

/**
 * Where to send an organizer who opens an organizer page while viewing the
 * website as someone who can't. Null when the page may open.
 */
export async function organizerPageRedirect(
  db: Env["DB"],
  request: Request,
  { actor }: Pick<Awaited<ReturnType<typeof accountContext>>, "actor">,
) {
  if (!(await requestViewer(db, request, actor))) return null;
  const { pathname, search } = new URL(request.url);
  return `/view-as?from=${encodeURIComponent(pathname + search)}`;
}

/** The volunteer event list exactly as the viewer would see it. */
export async function listViewerEvents(
  db: Env["DB"],
  viewer: EventViewer,
  view: "volunteer" | "past",
) {
  const events = await listEvents(db, viewer.actor, undefined, view);
  if (viewer.medicEligible === undefined) return events;
  return events.map((event) => {
    const row = { ...event, medicEligible: Number(viewer.medicEligible) };
    return {
      ...row,
      availableSpots: availableSignupSpots(row, row.confirmed, viewer.actor),
    };
  });
}
