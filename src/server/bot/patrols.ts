import { signupDeadline } from "../../data/event-unregistration";
import { patrolEnd } from "../../data/event-time";
import type { AuthBindings } from "../auth";
import { requireVolunteer, storedActor } from "../db/access";
import {
  changeSignup,
  ensurePatrolOccurrences,
  eventColumns,
  findEvent,
  rosterNameSql,
  type EventRow,
} from "../db/events";
import { recurringSignupWindowSql } from "../db/patrol-series";
import { signupMedicSql, signupNewVolunteerSql } from "../db/sql";
import { RequestError } from "../http";
import type {
  ChannelPatrol,
  HeldGroup,
  PatrolChannel,
  PatrolState,
  PatrolSummary,
  SignupResult,
} from "./contract";

/** Upcoming and running patrols shown at once. */
const channelPatrols = 3;
const maxCancelled = 25;

// The volunteer rules from listEvents, without the exceptions for people who
// already have a spot: a post is seen by everyone.
const visibleSql = `e.cancelled_at IS NULL AND e.hidden = 0 AND (e.series_id IS NOT NULL OR e.open = 1)`;
const notDeletedSql = `NOT EXISTS(SELECT 1 FROM event_audit a WHERE a.event_id = e.id AND a.action = 'deleted')
  AND NOT EXISTS(SELECT 1 FROM patrol_series_audit a WHERE a.series_id = e.series_id AND a.action = 'deleted')`;

interface Attendee {
  eventId: string;
  name: string;
  medic: number;
  newVolunteer: number;
}

async function rosters(db: Env["DB"], ids: string[]) {
  const { results } = await db
    .prepare(
      `SELECT s.event_id AS eventId, ${rosterNameSql} AS name,
        ${signupMedicSql()} AS medic, ${signupNewVolunteerSql()} AS newVolunteer
      FROM signup s LEFT JOIN profile p ON p.user_id = s.user_id LEFT JOIN user u ON u.id = s.user_id
      WHERE s.status = 'confirmed' AND s.event_id IN (SELECT value FROM json_each(?))
      ORDER BY s.created_at, s.id`,
    )
    .bind(JSON.stringify(ids))
    .all<Attendee>();
  return Map.groupBy(results, (person) => person.eventId);
}

function patrolState(event: EventRow, now: number): PatrolState {
  if (event.cancelledAt !== null) return "cancelled";
  if (patrolEnd(event) <= now) return "previous";
  if (signupDeadline(event) <= now) return "started";
  return event.open && !event.hidden ? "open" : "scheduled";
}

function present(
  event: EventRow,
  roster: Attendee[],
  origin: string,
  now: number,
): ChannelPatrol {
  const medics = roster.filter((person) => person.medic).length;
  const newVolunteers = roster.filter((person) => person.newVolunteer).length;
  const left = event.spots - roster.length;
  const medicsHeld = Math.max(0, event.minMedicSpots - medics);
  const newHeld = Math.max(0, event.minNewVolunteerSpots - newVolunteers);
  const heldFor: HeldGroup[] =
    left > 0 && left <= medicsHeld + newHeld
      ? [
          ...(medicsHeld ? (["medics"] as const) : []),
          ...(newHeld ? (["new_volunteers"] as const) : []),
        ]
      : [];
  return {
    id: event.id,
    title: event.title || "Patrol",
    startsAt: new Date(event.startsAt).toISOString(),
    endsAt: new Date(patrolEnd(event)).toISOString(),
    location: event.meetingPoint,
    url: `${origin}/events`,
    state: patrolState(event, now),
    signedUp: roster.length,
    spots: event.spots,
    medics: { signedUp: medics, min: event.minMedicSpots },
    newVolunteers: { signedUp: newVolunteers, max: event.maxNewVolunteers },
    heldFor,
    people: roster.map((person) => ({
      name: person.name,
      medic: Boolean(person.medic),
    })),
  };
}

/** Every patrol the Discord channel should show, oldest first. */
export async function loadPatrolChannel(
  bindings: Pick<AuthBindings, "DB" | "AUTH_BASE_URL">,
  now = Date.now(),
): Promise<PatrolChannel> {
  const db = bindings.DB;
  await ensurePatrolOccurrences(db);
  const select = `SELECT ${eventColumns} FROM event e WHERE ${notDeletedSql}`;
  // End times are Vancouver wall times, so compare them here, not in SQL.
  // Patrols last under a day; enough rows are read to pass any still running.
  const [recent, upcoming, cancelled] = (
    await db.batch<EventRow>([
      db
        .prepare(
          `${select} AND ${visibleSql} AND e.starts_at <= ?
          ORDER BY e.starts_at DESC, e.id DESC LIMIT 20`,
        )
        .bind(now),
      db
        .prepare(
          `${select} AND ${visibleSql} AND e.starts_at > ? AND ${recurringSignupWindowSql()}
          ORDER BY e.starts_at, e.id LIMIT ?`,
        )
        .bind(now, channelPatrols),
      db
        .prepare(
          `${select} AND e.cancelled_at IS NOT NULL AND e.starts_at > ?
          ORDER BY e.starts_at, e.id LIMIT ?`,
        )
        .bind(now, maxCancelled),
    ])
  ).map(({ results }) => results);
  const running = recent.filter((event) => patrolEnd(event) > now).reverse();
  const previous = recent
    .filter((event) => patrolEnd(event) <= now)
    .sort((a, b) => patrolEnd(b) - patrolEnd(a))
    .slice(0, 1);
  const events = [
    ...previous,
    ...[...running, ...upcoming].slice(0, channelPatrols),
    ...cancelled,
  ].sort((a, b) => a.startsAt - b.startsAt || (a.id < b.id ? -1 : 1));
  const people = await rosters(
    db,
    events.map((event) => event.id),
  );
  const origin = new URL(bindings.AUTH_BASE_URL).origin;
  return {
    patrols: events.map((event) =>
      present(event, people.get(event.id) ?? [], origin, now),
    ),
  };
}

/** Act on a patrol as the website account linked to a Discord user. The caller
 * must have verified that Discord user; the website's own rules decide. */
export async function changeSignupFromDiscord(
  bindings: Pick<AuthBindings, "DB" | "AUTH_BASE_URL"> & {
    DISCORD_GUILD_ID: string;
  },
  patrolId: string,
  discordUserId: string,
  action: "join" | "leave",
): Promise<SignupResult> {
  const db = bindings.DB;
  const origin = new URL(bindings.AUTH_BASE_URL).origin;
  const summary = async (): Promise<PatrolSummary | undefined> => {
    try {
      const event = await findEvent(db, patrolId);
      const roster = (await rosters(db, [patrolId])).get(patrolId) ?? [];
      const { people: _people, ...patrol } = present(
        event,
        roster,
        origin,
        Date.now(),
      );
      return patrol;
    } catch (error) {
      if (error instanceof RequestError && error.status === 404)
        return undefined;
      throw error;
    }
  };
  const patrol = await summary();
  if (!patrol) return { status: "not_found" };
  const link = await db
    .prepare(
      `SELECT d.user_id FROM discord_link d JOIN user u ON u.id = d.user_id
      WHERE d.discord_id = ? AND d.guild_id = ? AND u.deleted_at IS NULL`,
    )
    .bind(discordUserId, bindings.DISCORD_GUILD_ID)
    .first<{ user_id: string }>();
  if (!link)
    return {
      status: "not_linked",
      patrol,
      url: `${origin}/volunteer/account#account-discord-heading`,
    };
  const actor = await storedActor(bindings, link.user_id, "");
  if (!actor)
    return {
      status: "sign_in_required",
      patrol,
      url: `${origin}/volunteer/sign-in?returnTo=/events`,
    };
  try {
    requireVolunteer(actor);
  } catch (error) {
    if (error instanceof RequestError)
      return { status: "not_allowed", patrol, message: error.message };
    throw error;
  }
  // On Discord everyone has the volunteers' cutoff. Organizers can still make
  // late changes on the website.
  if (
    patrol.state !== "open" &&
    !(action === "leave" && patrol.state === "scheduled")
  )
    return { status: "closed", patrol };
  const signedUp = async () =>
    Boolean(
      await db
        .prepare(
          "SELECT 1 FROM signup WHERE event_id = ? AND user_id = ? AND status = 'confirmed'",
        )
        .bind(patrolId, actor.id)
        .first(),
    );
  // Capacity is checked before duplicates in the database, so someone already
  // on a full patrol would otherwise be told it is full.
  if ((await signedUp()) === (action === "join"))
    return {
      status: action === "join" ? "already_joined" : "not_joined",
      patrol,
    };
  try {
    await changeSignup(
      db,
      actor,
      patrolId,
      action === "join" ? "join" : "cancel",
    );
    return {
      status: action === "join" ? "joined" : "left",
      patrol: await summary(),
    };
  } catch (error) {
    if (!(error instanceof RequestError)) throw error;
    const current = await summary();
    if (!current) return { status: "not_found" };
    // A second click, or the website, may have finished the same change first.
    if ((await signedUp()) === (action === "join"))
      return {
        status: action === "join" ? "already_joined" : "not_joined",
        patrol: current,
      };
    if (
      error.code === "full" ||
      error.code === "new_volunteers_full" ||
      error.code === "held"
    )
      return { status: error.code, patrol: current, message: error.message };
    if (current.state !== "open")
      return { status: "closed", patrol: current, message: error.message };
    return { status: "not_allowed", patrol: current, message: error.message };
  }
}
