import assert from "node:assert/strict";
import { beforeEach, test } from "vitest";
import { env } from "cloudflare:workers";
import {
  changeSignupFromDiscord,
  loadPatrolChannel,
} from "../src/server/bot/patrols";
import { cancelEvent } from "../src/server/db/events";
import { storedActor } from "../src/server/db/access";

const guild = "100000000000000002";
const bindings = {
  DB: env.DB,
  AUTH_BASE_URL: "https://afterhoursoutreach.ca",
  DISCORD_GUILD_ID: guild,
};
const minute = 60_000;
const day = 24 * 60 * minute;
let people = 0;
const discord = new Map<string, string>();

async function person(
  id: string,
  { organizer = false, isNew = false, medic = false, linked = true } = {},
) {
  const created = ++people;
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO user (id,name,email,email_verified,role,created_at,updated_at) VALUES (?,?,?,1,?,0,0)",
    ).bind(id, id, `${id}@example.org`, organizer ? "organizer" : "volunteer"),
    env.DB.prepare(
      "INSERT INTO session (id,user_id,token,expires_at,created_at,updated_at) VALUES (?,?,?,?,0,0)",
    ).bind(`${id}-session`, id, `${id}-token`, Date.now() + day),
    env.DB.prepare(
      `INSERT INTO profile (user_id,first_name,last_name,preferred_name,phone,birth_date,emergency_contact_name,
        emergency_contact_phone,emergency_contact_relationship,heard_about_us,motivation,teams,
        medical_certification,training_experience,registered_at,updated_at,naloxone_completed_at)
        VALUES (?,?,'Private','','555-secret','2000-01-01','Contact','555','Friend','Friend','Help',?,'None','None',0,0,1)`,
    ).bind(id, id, JSON.stringify(medic ? ["medic"] : ["outreach"])),
    env.DB.prepare(
      `INSERT INTO volunteer_status (user_id,registration_approved,patrol_approved,approved_by,approved_at,updated_at)
        VALUES (?,1,?,?,?,0)`,
    ).bind(id, Number(!isNew), isNew ? null : id, isNew ? null : 1),
  ]);
  const discordId = `2000000000000${String(created).padStart(5, "0")}`;
  discord.set(id, discordId);
  if (linked)
    await env.DB.prepare(
      "INSERT INTO discord_link (user_id,discord_id,username,guild_id,consented_at,completed_at,next_attempt_at) VALUES (?,?,?,?,0,0,0)",
    )
      .bind(id, discordId, id, guild)
      .run();
}

async function patrol(
  id: string,
  startsAt: number,
  options: Record<string, number | string | null> = {},
) {
  const row = {
    id,
    type: "patrol",
    starts_at: startsAt,
    meeting_point: "Oppenheimer Park",
    spots: 12,
    min_medic_spots: 0,
    min_new_volunteer_spots: 0,
    max_new_volunteers: 4,
    open: 1,
    hidden: 0,
    created_by: "organizer",
    created_at: 1,
    updated_at: 1,
    // A full day, so tests do not depend on the time they run.
    end_time: vancouverClock(startsAt),
    ...options,
  };
  const keys = Object.keys(row);
  await env.DB.prepare(
    `INSERT INTO event (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`,
  )
    .bind(...Object.values(row))
    .run();
}
const vancouverClock = (instant: number) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Vancouver",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(instant);
const change = (action: "join" | "leave", id: string, event = "next") =>
  changeSignupFromDiscord(bindings, event, discord.get(id)!, action);
const states = async () =>
  (await loadPatrolChannel(bindings)).patrols.map(
    ({ id, state }) => `${id}:${state}`,
  );

beforeEach(async () => {
  people = 0;
  discord.clear();
  await person("organizer", { organizer: true });
});

test("the channel holds three current patrols, the latest previous one, and cancelled ones, in date order", async () => {
  const now = Date.now();
  assert.deepEqual(await states(), []);
  await patrol("older", now - 5 * day);
  await patrol("last", now - 3 * day);
  assert.deepEqual(await states(), ["last:previous"]);
  await patrol("d", now + 4 * day);
  await patrol("b", now + 2 * day);
  await patrol("c", now + 3 * day);
  await patrol("hidden", now + day, { hidden: 1 });
  await patrol("closed", now + day, { open: 0 });
  await patrol("a", now + day);
  assert.deepEqual(await states(), [
    "last:previous",
    "a:open",
    "b:open",
    "c:open",
  ]);
  const organizer = (await storedActor(bindings, "organizer", ""))!;
  await cancelEvent(env.DB, organizer, "b", 1, "");
  assert.deepEqual(await states(), [
    "last:previous",
    "a:open",
    "b:cancelled",
    "c:open",
    "d:open",
  ]);
});

test("a running patrol keeps its place, then closes at the cutoff", async () => {
  const now = Date.now();
  await patrol("early", now - 10 * minute);
  await patrol("next", now + day);
  assert.deepEqual(await states(), ["early:open", "next:open"]);
  await env.DB.prepare(
    "UPDATE event SET unregister_minutes=5 WHERE id='early'",
  ).run();
  assert.deepEqual(await states(), ["early:started", "next:open"]);
});

test("posts carry only display names, medic marks and counts", async () => {
  await patrol("next", Date.now() + day, {
    title: "Winter patrol",
    spots: 6,
    min_medic_spots: 2,
    min_new_volunteer_spots: 2,
  });
  await person("vince");
  await person("ivan", { medic: true });
  await person("ashe", { isNew: true, medic: true });
  for (const id of ["vince", "ivan", "ashe"])
    assert.equal((await change("join", id)).status, "joined");
  await env.DB.prepare(
    `INSERT INTO signup (id,event_id,added_by,manual_name,manual_medic,manual_new,created_at,updated_at)
    VALUES ('manual','next','organizer','Walk Inn',0,0,?,?)`,
  )
    .bind(Date.now() + minute, Date.now())
    .run();
  const [post] = (await loadPatrolChannel(bindings)).patrols;
  assert.equal(post.title, "Winter patrol");
  assert.deepEqual(post.people, [
    { name: "vince P.", medic: false },
    { name: "ivan P.", medic: true },
    { name: "ashe P.", medic: false }, // New volunteers don't count as medics.
    { name: "Walk I.", medic: false },
  ]);
  assert.deepEqual(post.medics, { signedUp: 1, min: 2 });
  assert.deepEqual(post.newVolunteers, { signedUp: 1, max: 4 });
  assert.deepEqual(post.heldFor, ["medics", "new_volunteers"]);
  assert.doesNotMatch(
    JSON.stringify(post),
    /example\.org|555|Private|session|"user|userId/,
  );
});

test("every reply is decided by the website's own rules", async () => {
  const now = Date.now();
  await patrol("next", now + day, { spots: 2, max_new_volunteers: 1 });
  await person("a", { isNew: true });
  await person("b", { isNew: true });
  await person("c");
  await person("d");
  const joined = await change("join", "a");
  assert.equal(joined.status, "joined");
  assert.equal(joined.patrol!.signedUp, 1);
  assert.equal("people" in joined.patrol!, false);
  assert.equal((await change("join", "a")).status, "already_joined");
  assert.equal((await change("join", "b")).status, "new_volunteers_full");
  assert.equal((await change("join", "c")).status, "joined");
  const full = await change("join", "d");
  assert.equal(full.status, "full");
  assert.equal(full.patrol!.signedUp, 2);
  assert.equal((await change("join", "a")).status, "already_joined");
  assert.equal((await change("leave", "d")).status, "not_joined");
  assert.equal((await change("leave", "c")).status, "left");
  assert.equal((await change("join", "d")).status, "joined");
  assert.equal(
    await env.DB.prepare(
      "SELECT count(*) AS n FROM event_audit WHERE action IN ('signup_joined','signup_cancelled')",
    ).first("n"),
    4,
  );

  await patrol("reserved", now + 2 * day, { spots: 2, min_medic_spots: 2 });
  const held = await change("join", "c", "reserved");
  assert.equal(held.status, "held");
  assert.deepEqual(held.patrol!.heldFor, ["medics"]);

  assert.equal((await change("join", "a", "missing")).status, "not_found");
  await patrol("shut", now + 3 * day, { open: 0 });
  assert.equal((await change("join", "a", "shut")).status, "closed");
});

test("account problems are told apart", async () => {
  await patrol("next", Date.now() + day);
  await person("stranger", { linked: false });
  const unlinked = await change("join", "stranger");
  assert.equal(unlinked.status, "not_linked");
  assert.match(unlinked.url!, /\/volunteer\/account#account-discord-heading$/);
  await person("away");
  await env.DB.prepare(
    "UPDATE session SET expires_at=1 WHERE user_id='away'",
  ).run();
  const expired = await change("join", "away");
  assert.equal(expired.status, "sign_in_required");
  assert.match(expired.url!, /\/volunteer\/sign-in/);
  await person("inactive");
  await env.DB.prepare(
    "UPDATE volunteer_status SET active=0 WHERE user_id='inactive'",
  ).run();
  const inactive = await change("join", "inactive");
  assert.equal(inactive.status, "not_allowed");
  assert.match(inactive.message!, /inactive.*@/);
  await person("waiting");
  await env.DB.prepare(
    "UPDATE volunteer_status SET registration_approved=0 WHERE user_id='waiting'",
  ).run();
  assert.match((await change("join", "waiting")).message!, /awaiting/);
  // A link made in another Discord server never counts here.
  assert.equal(
    (
      await changeSignupFromDiscord(
        { ...bindings, DISCORD_GUILD_ID: "100000000000000009" },
        "next",
        discord.get("organizer")!,
        "join",
      )
    ).status,
    "not_linked",
  );
});

test("the cutoff on Discord is the volunteers' one, for organizers too", async () => {
  await person("vic");
  await patrol("next", Date.now() - 10 * minute);
  assert.equal((await change("join", "vic")).status, "joined");
  await env.DB.prepare(
    "UPDATE event SET unregister_minutes=5 WHERE id='next'",
  ).run();
  for (const id of ["vic", "organizer"])
    for (const action of ["join", "leave"] as const)
      assert.equal((await change(action, id)).status, "closed");
});

test("simultaneous clicks fill the last spot exactly once", async () => {
  await patrol("next", Date.now() + day, { spots: 1 });
  await person("x");
  await person("y");
  const results = await Promise.all([change("join", "x"), change("join", "y")]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [
    "full",
    "joined",
  ]);
  const winner = results[0].status === "joined" ? "x" : "y";
  const repeated = await Promise.all([
    change("leave", winner),
    change("leave", winner),
  ]);
  assert.deepEqual(repeated.map(({ status }) => status).sort(), [
    "left",
    "not_joined",
  ]);
});
