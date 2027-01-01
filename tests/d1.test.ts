import assert from "node:assert/strict";
import { test, vi } from "vitest";
import { vancouverInput, patrolEnd } from "../src/data/event-time";
import { env } from "cloudflare:workers";
import { localEventFixtures } from "../scripts/local-event-fixtures";
import { localAccountFixtures } from "../scripts/local-account-fixtures";
import { personDisplayName } from "../src/data/person-name";
import { applicationDisplayName } from "../src/data/application";
import { applicationStatus } from "../src/data/volunteer-list";
import { personDisplayNameSql } from "../src/server/db/sql";
import { createDatabase } from "../src/server/db";
import { event } from "../src/server/db/schema";
import {
  changeSignup,
  recordKits,
  readPatrolChanges,
  patrolActivity,
  addManualSignup,
  editManualSignup,
  addEventVolunteers,
  searchSignupCandidates,
  cancelEvent,
  saveEvent,
  listUpcomingPublicEvents,
  savePatrolSeries,
  findEvent,
  listEvents,
  listPublicRosters,
  listRosters,
  manageSignup,
} from "../src/server/db/events";
import {} from "../src/server/db/policy";
import {
  listLeadRosters,
  markAttendance,
  viewEmergencyContact,
} from "../src/server/db/patrol-leads";
import {
  loadApplicationDraft,
  saveApplicationDraft,
  discardApplicationDraft,
  loadApplicationDraftState,
} from "../src/server/db/application-drafts";
import {
  hasApplied,
  loadProfile,
  loadSubmittedApplication,
  saveProfile,
} from "../src/server/db/profiles";
import { codeOfConductVersion } from "../src/data/code-of-conduct";
import {
  isApplicationComplete,
  loadApplicationProgress,
} from "../src/server/db/application-progress";
import type { Actor } from "../src/server/db/access";
import { listAuditLog, listAuditUsers } from "../src/server/db/audit-log";
import {
  applicationDraftAnswersSchema,
  draftProfileValues,
} from "../src/data/application-draft";
import { RequestError } from "../src/server/http";
import {
  setRole,
  findVolunteer,
  setRoles,
  listVolunteers,
  listApplications,
  countReadyApplications,
  setVolunteerStatus,
  rejectApplication,
  viewVolunteerProfile,
} from "../src/server/db/volunteers";
import {
  finishFirstPatrols,
  setOgVolunteer,
} from "../src/server/db/new-volunteers";
import {
  listVestInterest,
  loadVestInterest,
  setVest,
  setVestInterest,
  loadVestStock,
  setVestStock,
} from "../src/server/db/vests";
import {
  medicNotificationDates,
  pendingMedicNotifications,
  queueMedicCertificationNotifications,
} from "../src/server/db/medic-certifications";
import { processMedicCertificationNotifications } from "../src/server/medic-certifications";
import { deliverNotifications } from "../src/server/events/notifications";
import {
  createDisposableAccount,
  deleteLocalAccount,
} from "../src/dev/server/local-accounts";
import { completeLocalApplicationStep } from "../src/dev/server/application-steps";
import { emailError, emailSender } from "./helpers/email-sender";
import { resetAccountState } from "../src/dev/server/account-states";
import { listLocalAccounts } from "../src/dev/server/account-list";
import {
  manualAccountPresets,
  localAccountUserId,
  developmentPresetStatus,
  developmentAccountStatus,
} from "../src/dev/accounts";

test("JS and SQL share preferred first name plus Unicode last initial formatting without changing answers", async () => {
  for (const [firstName, lastName, preferredName, legacyName, expected] of [
    ["Alexandra", "Montgomery", "Alex", "Stale Full Name", "Alex M."],
    ["Alexandra", "Montgomery", "", "Stale Full Name", "Alexandra M."],
    ["Mary", "Jones", "Mary  Jane", "Ignored", "Mary  Jane J."],
    ["Élodie", "\t李\u00a0", " \u2003", "Ignored", "Élodie 李."],
    ["Alex", "𠮷田", "Alex Montgomery", "Ignored", "Alex Montgomery 𠮷."],
    [null, null, "Multiword Preferred", "Ignored", "Multiword Preferred"],
    ["First", null, "", "Ignored Surname", "First"],
    [null, "Surname", null, "Ignored Name", "S."],
    [null, null, null, " Legacy\tMiddle\u00a0Surname ", "Legacy S."],
    [null, null, null, "OneName", "OneName"],
    [null, null, null, " ", ""],
  ]) {
    const names = { firstName, lastName, preferredName };
    assert.equal(personDisplayName(names, legacyName!), expected);
    if (firstName)
      assert.equal(
        applicationDisplayName({
          firstName,
          lastName: lastName ?? "",
          preferredName: preferredName ?? "",
          middleNames: "Marie",
        }),
        expected,
      );
    const sql = personDisplayNameSql({
      firstName: "input.firstName",
      lastName: "input.lastName",
      preferredName: "input.preferredName",
      legacyName: "input.legacyName",
    });
    assert.equal(
      await env.DB.prepare(
        `WITH input AS (
      SELECT ? AS firstName, ? AS lastName, ? AS preferredName, ? AS legacyName
    ) SELECT ${sql} AS name FROM input`,
      )
        .bind(firstName, lastName, preferredName, legacyName)
        .first("name"),
      expected,
    );
  }
});

test("Drizzle and capacity constraints work in the D1 runtime", async () => {
  const binding = env.DB;
  for (const id of ["organizer", "alice", "bob"]) {
    await binding
      .prepare(
        "INSERT INTO user (id, name, email, role, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)",
      )
      .bind(
        id,
        id,
        `${id}@example.org`,
        id === "organizer" ? "organizer" : "volunteer",
      )
      .run();
  }
  for (const id of ["alice", "bob"]) {
    await binding
      .prepare(
        `INSERT INTO profile (
        user_id, preferred_name, phone, birth_date, emergency_contact_name,
        emergency_contact_phone, emergency_contact_relationship, heard_about_us,
        motivation, teams, medical_certification, training_experience, registered_at, updated_at
      ) VALUES (?, ?, '555', '2000-01-01', 'Contact', '555', 'Friend', 'Friend', 'Help', '[]', 'None', 'None', 0, 0)`,
      )
      .bind(id, id)
      .run();
    await binding
      .prepare(
        "INSERT INTO volunteer_status (user_id, registration_approved, updated_at) VALUES (?, 1, 0)",
      )
      .bind(id)
      .run();
  }

  const database = createDatabase(binding);
  await binding
    .prepare(
      "UPDATE volunteer_status SET patrol_approved=1,approved_by='organizer',approved_at=0",
    )
    .run();
  const now = new Date();
  await database.insert(event).values({
    id: "orientation",
    type: "patrol",
    starts_at: new Date(now.getTime() + 86_400_000),
    meeting_point: "Meeting point",
    spots: 3,
    min_new_volunteer_spots: 0,
    created_by: "organizer",
    created_at: now,
    updated_at: now,
  });
  const rows = await database.select().from(event);
  assert.equal(rows[0].starts_at instanceof Date, true);
  assert.equal(rows[0].open, true);

  const attempts = await Promise.allSettled(
    ["alice", "bob"].map((id) =>
      binding
        .prepare(
          "INSERT INTO signup (id, event_id, user_id, created_at, updated_at) VALUES (?, 'orientation', ?, 0, 0)",
        )
        .bind(id, id)
        .run(),
    ),
  );
  assert.equal(
    attempts.filter((result) => result.status === "fulfilled").length,
    1,
  );
  const failure = attempts.find((result) => result.status === "rejected");
  assert.ok(failure?.status === "rejected");
  assert.match(String(failure.reason), /signup_places_reserved/);
  const count = await binding
    .prepare("SELECT count(*) AS count FROM signup WHERE status = 'confirmed'")
    .first<{ count: number }>();
  assert.equal(count?.count, 1);
});

async function draftActor(id = "draft-volunteer"): Promise<Actor> {
  await env.DB.prepare(
    "INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, 'Unsubmitted', ?, 1, 0, 0)",
  )
    .bind(id, `${id}@example.org`)
    .run();
  await env.DB.prepare(
    "INSERT INTO session (id, user_id, token, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)",
  )
    .bind(`${id}-session`, id, `${id}-token`, Date.now() + 3_600_000)
    .run();
  return {
    id,
    name: "Unsubmitted",
    role: "volunteer",
    sessionId: `${id}-session`,
    twoFactorEnabled: false,
    twoFactorVerified: false,
    applicationSubmitted: false,
    applicationComplete: false,
    naloxoneCompleted: false,
    active: false,
    applicationApproved: false,
    patrolApproved: false,
  };
}

async function manualRosterActor(
  id: string,
  role: Actor["role"],
): Promise<Actor> {
  const actor = {
    ...(await draftActor(id)),
    role,
    applicationSubmitted: true,
    applicationComplete: true,
    naloxoneCompleted: true,
    applicationApproved: true,
    active: true,
    patrolApproved: true,
  };
  await env.DB.prepare("UPDATE user SET role=? WHERE id=?")
    .bind(role, id)
    .run();
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO profile (user_id,preferred_name,phone,birth_date,emergency_contact_name,
      emergency_contact_phone,emergency_contact_relationship,heard_about_us,motivation,teams,
      medical_certification,training_experience,registered_at,naloxone_completed_at,updated_at)
      VALUES (?,?,'555','2000-01-01','Contact','555','Friend','Friend','Help','[]','None','None',0,0,0)`,
    ).bind(id, id),
    env.DB.prepare(
      `INSERT INTO volunteer_status (user_id,registration_approved,patrol_approved,approved_by,approved_at,updated_at)
      VALUES (?,1,1,'manual-organizer',0,0)`,
    ).bind(id),
  ]);
  return actor;
}

const noRoles = {
  director: false,
  developer: false,
  teamLead: false,
  operations: false,
};

test("directors set several roles at once; stale pages, volunteers and unapproved accounts are refused", async () => {
  const director = await manualRosterActor("manual-organizer", "organizer");
  const person = await manualRosterActor("person", "volunteer");
  const stored = () =>
    env.DB.prepare(
      "SELECT role, developer_label AS developer, director_label AS director, team_lead AS lead, operations FROM user WHERE id='person'",
    ).first();
  const both = { ...noRoles, director: true, developer: true };
  await env.DB.prepare(
    "UPDATE user SET developer_label=1, director_label=1 WHERE id='manual-organizer'",
  ).run();

  await assert.rejects(
    setRoles(env.DB, person, "person", both),
    statusError(403),
  );
  await setRoles(env.DB, director, "person", both, true, noRoles);
  assert.deepEqual(await stored(), {
    role: "organizer",
    developer: 1,
    director: 1,
    lead: 0,
    operations: 0,
  });
  // Another director's page still shows no roles.
  await assert.rejects(
    setRoles(
      env.DB,
      director,
      "person",
      { ...noRoles, operations: true },
      false,
      noRoles,
    ),
    statusError(409),
  );
  // Saving the same roles again records nothing.
  await setRoles(env.DB, director, "person", both, true, both);
  await setRoles(env.DB, director, "person", {
    ...noRoles,
    developer: true,
    teamLead: true,
  });
  // A page from before the release sends one role and keeps the rest.
  await setRole(env.DB, director, "person", "volunteer");
  assert.deepEqual(await stored(), {
    role: "volunteer",
    developer: 0,
    director: 0,
    lead: 1,
    operations: 0,
  });
  assert.deepEqual(
    (
      await env.DB.prepare(
        "SELECT changed_fields AS fields FROM audit_log WHERE subject_id='person' AND action='role_changed' ORDER BY rowid",
      ).all<{ fields: string }>()
    ).results.map(({ fields }) => JSON.parse(fields)),
    [["director", "developer"], ["director", "teamLead"], ["developer"]],
  );
  assert.deepEqual(
    (
      await env.DB.prepare(
        "SELECT subject FROM event_notification WHERE user_id='person'",
      ).all()
    ).results,
    [{ subject: "You're now a director and a developer" }],
  );

  await env.DB.prepare(
    "UPDATE volunteer_status SET registration_approved=0, patrol_approved=0 WHERE user_id='person'",
  ).run();
  for (const key of ["director", "operations"] as const)
    await assert.rejects(
      setRoles(env.DB, director, "person", {
        ...noRoles,
        teamLead: true,
        [key]: true,
      }),
      statusError(409),
    );
});

test("only developers change directors and developers, until no active developer is left", async () => {
  const director = await manualRosterActor("manual-organizer", "organizer");
  const developer = await manualRosterActor("developer", "organizer");
  await manualRosterActor("other-director", "organizer");
  await manualRosterActor("person", "volunteer");
  await env.DB.prepare(
    "UPDATE user SET developer_label=1 WHERE id='developer'",
  ).run();
  const locked = async (actor: Actor) =>
    (await findVolunteer(env.DB, actor, "person"))?.accessLocked;
  const deactivate = async (actor: Actor, userId: string) =>
    setVolunteerStatus(env.DB, actor, {
      userId,
      version: (await findVolunteer(env.DB, actor, userId))!.updatedAt,
      active: false,
    });
  const directorRole = { ...noRoles, director: true };
  const lead = { ...noRoles, teamLead: true };

  assert.deepEqual([await locked(director), await locked(developer)], [1, 0]);
  // Directors can't give, take or add to full access, including their own.
  for (const [id, roles] of [
    ["person", directorRole],
    ["person", { ...noRoles, developer: true }],
    ["other-director", noRoles],
    ["other-director", { ...directorRole, teamLead: true }],
    ["manual-organizer", { ...directorRole, developer: true }],
    ["developer", noRoles],
  ] as const)
    await assert.rejects(
      setRoles(env.DB, director, id, roles),
      statusError(403),
    );
  await assert.rejects(
    setRole(env.DB, director, "person", "organizer"),
    statusError(403),
  );
  for (const id of ["other-director", "developer"])
    await assert.rejects(deactivate(director, id), statusError(403));

  await setRoles(env.DB, director, "person", lead);
  await deactivate(developer, "other-director");
  await setRoles(env.DB, developer, "person", directorRole);
  await setRoles(env.DB, developer, "person", noRoles);
  await deactivate(director, "person");

  await env.DB.prepare(
    "UPDATE volunteer_status SET active=0 WHERE user_id='developer'",
  ).run();
  assert.equal(await locked(director), 0);
  await setRoles(env.DB, director, "other-director", noRoles);
});

test("team leads take attendance, record kits and see emergency contacts only on patrols they are registered for", async () => {
  const hour = 3_600_000;
  const director = await manualRosterActor("manual-organizer", "organizer");
  const lead = await manualRosterActor("lead", "volunteer");
  const otherLead = await manualRosterActor("other-lead", "volunteer");
  const member = await manualRosterActor("member", "volunteer");
  const signup = (event: string, user: string) =>
    env.DB.prepare(
      "INSERT INTO signup (id,event_id,user_id,created_at,updated_at) VALUES (?,?,?,0,0)",
    ).bind(`${event}-${user}`, event, user);
  await env.DB.batch([
    ...["led", "other"].map((id) =>
      env.DB.prepare(
        `INSERT INTO event (id,type,starts_at,meeting_point,spots,min_medic_spots,min_new_volunteer_spots,open,created_by,created_at,updated_at)
        VALUES (?,'patrol',?,'Point',6,0,0,1,?,0,0)`,
      ).bind(id, Date.now() + 48 * hour, director.id),
    ),
    signup("led", "lead"),
    signup("led", "member"),
    signup("other", "other-lead"),
    signup("other", "member"),
    env.DB.prepare(
      "INSERT INTO signup (id,event_id,manual_name,added_by,created_at,updated_at) VALUES ('led-guest','led','Guest Person',?,1,1)",
    ).bind(director.id),
  ]);
  const moveTo = (startsAt: number) =>
    env.DB.prepare("UPDATE event SET starts_at=?").bind(startsAt).run();
  const kits = (kitsStart: number | null) => ({ kitsStart, kitsLeft: null });
  const event = async (actor: Actor, id = "led") =>
    (await listEvents(env.DB, actor)).find((row) => row.id === id)!;
  const allowed = async () => {
    assert.match(
      (await viewEmergencyContact(env.DB, lead, "led-member")).name,
      /Contact/,
    );
    await markAttendance(env.DB, lead, "led-member", true);
  };
  const refused = async (actor: Actor, id = "led-member") => {
    await assert.rejects(
      viewEmergencyContact(env.DB, actor, id),
      statusError(403),
    );
    await assert.rejects(
      markAttendance(env.DB, actor, id, true),
      statusError(403),
    );
  };

  // Being registered is not enough without the role.
  await moveTo(Date.now() + 2 * hour);
  await refused(lead);
  await moveTo(Date.now() + 48 * hour);
  for (const id of ["lead", "other-lead"])
    await setRoles(env.DB, director, id, { ...noRoles, teamLead: true });
  assert.deepEqual(
    (await listPublicRosters(env.DB, member, ["led"])).people.map(
      ({ teamLead }) => teamLead,
    ),
    [1, 0, 0],
  );

  // Two days early, the lead has nothing extra yet.
  await refused(lead);
  assert.deepEqual(
    await listLeadRosters(env.DB, lead, [await event(lead)]),
    [],
  );

  await moveTo(Date.now() + 2 * hour);
  await allowed();
  await recordKits(env.DB, lead, "led", kits(12), kits(null));
  const led = await event(lead);
  assert.deepEqual([led.leading, led.kitsStart], [1, 12]);
  assert.equal((await event(member)).kitsStart, null);
  const roster = await listLeadRosters(env.DB, lead, [led]);
  assert.deepEqual(
    roster.map(({ id, hasAccount, attended }) => [id, hasAccount, attended]),
    [
      ["led-lead", 1, null],
      ["led-member", 1, 1],
      ["led-guest", 0, null],
    ],
  );
  assert.doesNotMatch(JSON.stringify(roster), /userId|555|Friend/);
  // Name-only attendees have no contact on file, but can be marked.
  await assert.rejects(
    viewEmergencyContact(env.DB, lead, "led-guest"),
    statusError(404),
  );
  await markAttendance(env.DB, lead, "led-guest", false);

  // Nobody else, and not the other patrol.
  for (const actor of [otherLead, member]) {
    await refused(actor);
    await assert.rejects(
      recordKits(env.DB, actor, "led", kits(1), kits(12)),
      statusError(403),
    );
    assert.deepEqual(
      await listLeadRosters(env.DB, actor, [{ ...led, leading: 1 }]),
      [],
    );
  }
  await refused(lead, "other-member");
  await assert.rejects(
    recordKits(env.DB, lead, "other", kits(1), kits(null)),
    statusError(403),
  );
  // Leading a patrol opens no director tools.
  await assert.rejects(listRosters(env.DB, lead, ["led"]), statusError(403));
  await assert.rejects(
    viewVolunteerProfile(env.DB, lead, "member"),
    statusError(403),
  );

  // Each view is logged, without the contact's details; refusals are not.
  const views = await env.DB.prepare(
    "SELECT * FROM audit_log WHERE action='emergency_contact_viewed'",
  ).all<Record<string, unknown>>();
  assert.deepEqual(
    views.results.map((row) => [row.actor_id, row.subject_id]),
    [["lead", "member"]],
  );
  assert.doesNotMatch(JSON.stringify(views.results), /555|Friend/);

  // Access ends with the role, the registration, or the day after.
  const role = (value: number) =>
    env.DB.prepare("UPDATE user SET team_lead=? WHERE id='lead'")
      .bind(value)
      .run();
  await role(0);
  await refused(lead);
  await role(1);
  await env.DB.prepare(
    "UPDATE signup SET status='cancelled' WHERE id='led-lead'",
  ).run();
  await refused(lead);
  await env.DB.prepare(
    "UPDATE signup SET status='confirmed' WHERE id='led-lead'",
  ).run();
  await allowed();
  await moveTo(Date.now() - 48 * hour);
  await refused(lead);
  // Directors can still correct attendance.
  await markAttendance(env.DB, director, "led-member", null);
  assert.equal(
    (await listRosters(env.DB, director, ["led"])).find(
      ({ id }) => id === "led-member",
    )!.attended,
    null,
  );
});

test("only directors and a patrol's team leads see vests, and owning one ends interest", async () => {
  const director = await manualRosterActor("manual-organizer", "organizer");
  const lead = await manualRosterActor("lead", "volunteer");
  const member = await manualRosterActor("member", "volunteer");
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO event (id,type,starts_at,meeting_point,spots,min_medic_spots,min_new_volunteer_spots,open,created_by,created_at,updated_at)
      VALUES ('vests','patrol',?,'Point',6,0,0,1,?,0,0)`,
    ).bind(Date.now() + 48 * 3_600_000, director.id),
    ...[lead, member].map(({ id }) =>
      env.DB.prepare(
        "INSERT INTO signup (id,event_id,user_id,created_at,updated_at) VALUES (?,'vests',?,0,0)",
      ).bind(`vests-${id}`, id),
    ),
    env.DB.prepare(
      "INSERT INTO signup (id,event_id,manual_name,manual_new,added_by,created_at,updated_at) VALUES ('vests-guest','vests','Guest',1,?,1,1)",
    ).bind(director.id),
  ]);
  await setRoles(env.DB, director, lead.id, { ...noRoles, teamLead: true });
  const needed = async (actor: Actor, view?: "manage") => {
    const row = (await listEvents(env.DB, actor, view)).find(
      ({ id }) => id === "vests",
    )!;
    return [row.vestsNeeded, row.newVolunteerVestsNeeded];
  };
  const isNew = Number(!member.patrolApproved) + Number(!lead.patrolApproved);
  assert.deepEqual(await needed(director, "manage"), [3, 1 + isNew]);
  assert.deepEqual(await needed(lead), [3, 1 + isNew]);
  assert.deepEqual(await needed(member), [null, null]);

  // Asking twice keeps the first date; only for your own account.
  const interest = (interested: boolean, actor = member) =>
    setVestInterest(env.DB, actor, { userId: member.id, interested });
  const first = await interest(true);
  assert.equal(typeof first.interestedAt, "number");
  assert.deepEqual(await interest(true), first);
  await assert.rejects(interest(true, lead), statusError(403));
  assert.deepEqual(
    (await listVestInterest(env.DB, director)).map(({ id }) => id),
    [member.id],
  );
  await assert.rejects(listVestInterest(env.DB, lead), statusError(403));
  assert.deepEqual(await interest(false), { interestedAt: null });
  await interest(true);

  const set = (change: string, actor = director) =>
    setVest(env.DB, actor, { userId: member.id, change });
  await assert.rejects(set("own", lead), statusError(403));
  const before = await findVolunteer(env.DB, director, member.id);
  await set("own");
  await set("own");
  const owner = (await findVolunteer(env.DB, director, member.id))!;
  assert.deepEqual([owner.ownVest, owner.vestInterestAt], [1, null]);
  // Access decisions already open on a page stay valid.
  assert.equal(owner.updatedAt, before!.updatedAt);
  assert.deepEqual(await listVestInterest(env.DB, director), []);
  assert.equal(await loadVestInterest(env.DB, member.id), null);
  await assert.rejects(interest(true), statusError(409));
  assert.equal((await needed(director, "manage"))[0], 2);
  assert.deepEqual(
    (await listRosters(env.DB, director, ["vests"])).map(
      ({ ownVest }) => ownVest,
    ),
    [0, 1, 0],
  );
  assert.doesNotMatch(
    JSON.stringify(await listPublicRosters(env.DB, member, ["vests"])),
    /vest"|ownVest/,
  );

  // Directors keep the counts; team leads see how many spares there are.
  assert.deepEqual(await loadVestStock(env.DB), { spare: 5, forSale: 3 });
  await assert.rejects(
    setVestStock(env.DB, lead, { spare: 1, forSale: 0 }),
    statusError(403),
  );
  await assert.rejects(
    setVestStock(env.DB, director, { spare: -1, forSale: 0 }),
    statusError(400),
  );
  await setVestStock(env.DB, director, { spare: 4, forSale: 1 });
  await setVestStock(env.DB, director, { spare: 1, forSale: 0 });
  assert.deepEqual(await loadVestStock(env.DB), { spare: 1, forSale: 0 });
  for (const [actor, spare] of [
    [lead, 1],
    [member, null],
  ] as const)
    assert.equal(
      (await listEvents(env.DB, actor)).find(({ id }) => id === "vests")!
        .spareVests,
      spare,
    );

  await set("none");
  await interest(true);
  await set("clear-interest");
  assert.deepEqual(await loadVestInterest(env.DB, member.id), {
    interestedAt: null,
  });
  const audits = await env.DB.prepare(
    "SELECT changed_fields AS fields FROM audit_log WHERE actor_id=? AND action='profile_updated' ORDER BY rowid",
  )
    .bind(director.id)
    .all<{ fields: string }>();
  assert.deepEqual(
    audits.results.map(({ fields }) => fields),
    ['["ownVest"]', '["ownVest"]', '["vestInterest"]'],
  );
});

test("organizer audit history combines all sources, paginates tied timestamps, and respects access", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("audit-volunteer", "volunteer");
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO event
      (id,type,starts_at,meeting_point,spots,created_by,created_at,updated_at,cancelled_at)
      VALUES ('audit-event','patrol',1000,'Point',6,?,0,0,2000)`,
    ).bind(organizer.id),
    env.DB.prepare(
      `INSERT INTO patrol_series
      (id,first_date,local_time,interval_weeks,meeting_point,spots,created_by,created_at,updated_at)
      VALUES ('audit-series','2026-11-01','19:00',1,'Point',6,?,0,0)`,
    ).bind(organizer.id),
    env.DB.prepare(
      `UPDATE profile SET motivation='Private application answer'
      WHERE user_id=?`,
    ).bind(volunteer.id),
  ]);
  await env.DB.batch([
    ...Array.from({ length: 51 }, (_, index) =>
      env.DB.prepare(
        `INSERT INTO audit_log
      (id,actor_id,subject_id,action,changed_fields,created_at)
      VALUES (?,?,?,'profile_updated','["motivation"]',2000)`,
      ).bind(
        `audit-${String(index).padStart(2, "0")}`,
        organizer.id,
        volunteer.id,
      ),
    ),
    env.DB.prepare(
      `INSERT INTO event_audit
      (id,event_id,actor_id,action,changed_fields,created_at)
      VALUES ('audit-cancel','audit-event',?,'cancelled','["cancelledAt"]',2000)`,
    ).bind(organizer.id),
    env.DB.prepare(
      `INSERT INTO patrol_series_audit
      (id,series_id,actor_id,action,changed_fields,created_at)
      VALUES ('audit-stop','audit-series',?,'stopped','["stoppedFrom"]',2000)`,
    ).bind(organizer.id),
  ]);

  for (const actor of [
    volunteer,
    { ...organizer, active: false },
    { ...organizer, twoFactorEnabled: true, twoFactorVerified: false },
  ])
    await assert.rejects(listAuditLog(env.DB, actor), { status: 403 });

  const first = await listAuditLog(env.DB, organizer);
  assert.equal(first.entries.length, 50);
  assert.ok(first.next);
  assert.equal(first.entries[0].action, "stopped");
  assert.equal(first.entries[0].subjectName, "Recurring event · Point");
  assert.equal(first.entries[1].actorName, organizer.id);
  assert.equal(first.entries[1].subjectName, volunteer.id);
  assert.deepEqual(first.entries[1].changedFields, [
    "What motivates you to volunteer with us?",
  ]);
  assert.equal(first.entries[1].actorId, organizer.id);
  assert.equal(typeof first.entries[1].subjectApproved, "boolean");
  assert.equal(first.entries[0].subjectApproved, null);
  const stops = await listAuditLog(env.DB, organizer, undefined, {
    users: [],
    actions: ["series:stopped", "event:cancelled"],
  });
  assert.deepEqual(
    stops.entries.map(({ id }) => id),
    ["audit-stop", "audit-cancel"],
  );
  assert.equal(
    (
      await listAuditLog(env.DB, organizer, undefined, {
        users: [volunteer.id],
        actions: [],
      })
    ).entries.length,
    0,
  );
  assert.equal(
    (
      await listAuditLog(env.DB, organizer, undefined, {
        users: [volunteer.id, organizer.id],
        actions: ["series:stopped"],
      })
    ).entries.length,
    1,
  );
  assert.deepEqual(
    (await listAuditUsers(env.DB, organizer)).map(({ id }) => id),
    [organizer.id],
  );
  const second = await listAuditLog(env.DB, organizer, first.next);
  assert.equal(second.entries.length, 3);
  assert.equal(second.next, undefined);
  assert.equal(second.entries.at(-1)?.action, "cancelled");
  assert.equal(second.entries.at(-1)?.startsAt, 1000);
  assert.equal(
    new Set([...first.entries, ...second.entries].map(({ id }) => id)).size,
    53,
  );
  assert.ok(
    !JSON.stringify([first, second]).includes("Private application answer"),
  );

  await env.DB.prepare("DELETE FROM session WHERE id=?")
    .bind(organizer.sessionId)
    .run();
  assert.deepEqual((await listAuditLog(env.DB, organizer)).entries, []);
});

test("manual edits preserve registration identity and enforce permissions, versions and new volunteer limits", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("edit-viewer", "volunteer");
  const event = "editable";
  await env.DB.prepare(
    `INSERT INTO event (id,type,includes_orientation,starts_at,meeting_point,spots,
      min_medic_spots,min_new_volunteer_spots,max_new_volunteers,created_by,created_at,updated_at)
      VALUES (?,'patrol',1,?,'Point',4,0,0,1,?,0,0)`,
  )
    .bind(event, Date.now() + 86400000, organizer.id)
    .run();
  const input = { name: "Original Name", medic: false, newVolunteer: false };
  await addManualSignup(env.DB, organizer, event, input);
  const [before] = await listRosters(env.DB, organizer, [event]);
  const change = { name: " Corrected Name ", medic: true, newVolunteer: true };
  await assert.rejects(
    editManualSignup(
      env.DB,
      volunteer,
      before.id,
      before.signupVersion,
      change,
    ),
    statusError(403),
  );
  await assert.rejects(
    editManualSignup(env.DB, organizer, before.id, before.signupVersion, {
      ...change,
      name: " ",
    }),
    statusError(400),
  );
  await editManualSignup(
    env.DB,
    organizer,
    before.id,
    before.signupVersion,
    change,
  );
  await assert.rejects(
    editManualSignup(env.DB, organizer, before.id, before.signupVersion, input),
    statusError(409),
  );
  const [after] = await listRosters(env.DB, organizer, [event]);
  assert.deepEqual(
    [
      after.id,
      after.registeredAt,
      after.fullName,
      after.category,
      after.medicMark,
    ],
    [before.id, before.registeredAt, "Corrected Name", "new-volunteer", 1],
  );
  await addManualSignup(env.DB, organizer, event, input);
  const second = (await listRosters(env.DB, organizer, [event])).find(
    (r) => r.id !== after.id,
  )!;
  // Correcting badges isn't held to the event's places.
  await editManualSignup(
    env.DB,
    organizer,
    second.id,
    second.signupVersion,
    change,
  );
  assert.equal(
    await env.DB.prepare(
      "SELECT count(*) FROM event_audit WHERE event_id=? AND action='signup_manually_edited'",
    )
      .bind(event)
      .first("count(*)"),
    2,
  );
});

test("organizers add, move and remove name-only attendees with shared rosters, limits, audits and no mail", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("manual-viewer", "volunteer");
  for (const [id, reserved] of [
    ["manual-source", 1],
    ["manual-destination", 1],
    // Takes no new volunteers.
    ["manual-full", 0],
  ] as const)
    await env.DB.prepare(
      `INSERT INTO event (id,type,min_new_volunteer_spots,starts_at,meeting_point,spots,
      min_medic_spots,max_new_volunteers,created_by,created_at,updated_at)
      VALUES (?,'patrol',?,?,'Point',4,1,?,?,0,0)`,
    )
      .bind(id, reserved, Date.now() + 86_400_000, reserved * 2, organizer.id)
      .run();
  const input = { name: "General Person", medic: false, newVolunteer: false };
  await assert.rejects(
    addManualSignup(env.DB, volunteer, "manual-source", input),
    statusError(403),
  );
  for (const name of ["", "   ", "x".repeat(201)])
    await assert.rejects(
      addManualSignup(env.DB, organizer, "manual-source", { ...input, name }),
      statusError(400),
    );
  for (const [name, medic, newVolunteer] of [
    [" General Person ", false, false],
    ["Medic Person", true, false],
    ["New Person", false, true],
    ["NewMedic Person", true, true],
  ] as const)
    await addManualSignup(env.DB, organizer, "manual-source", {
      name,
      medic,
      newVolunteer,
    });
  const counts = (
    await listEvents(env.DB, volunteer, undefined, "volunteer")
  ).find(({ id }) => id === "manual-source")!;
  assert.deepEqual(
    [counts.confirmed, counts.medicConfirmed, counts.newVolunteerConfirmed],
    [4, 1, 2],
  );
  const roster = await listRosters(env.DB, organizer, ["manual-source"]);
  assert.equal(roster.length, 4);
  assert.ok(roster.every(({ userId }) => userId === null));
  assert.ok(
    roster.every(
      ({ addedById, addedByName }) =>
        addedById === organizer.id && addedByName === organizer.id,
    ),
  );
  assert.deepEqual(
    roster.map(({ fullName }) => fullName),
    ["General Person", "Medic Person", "New Person", "NewMedic Person"],
  );
  assert.deepEqual(
    roster.map(({ name, category, medicMark }) => [name, category, medicMark]),
    [
      ["General P.", "outreach-volunteer", 0],
      ["Medic P.", "medic", 1],
      ["New P.", "new-volunteer", 0],
      ["NewMedic P.", "new-volunteer", 1],
    ],
  );
  const publicRoster = await listPublicRosters(env.DB, volunteer, [
    "manual-source",
  ]);
  assert.deepEqual(
    publicRoster.people,
    roster.map(({ eventId, name, category, medicMark, teamLead }) => ({
      eventId,
      name,
      category,
      medicMark,
      teamLead,
    })),
  );
  assert.doesNotMatch(
    JSON.stringify(publicRoster),
    /userId|addedBy|Person|manual_name|manual_medic|manual_new/,
  );
  assert.equal(
    await env.DB.prepare("SELECT count(*) n FROM user").first("n"),
    2,
  );
  assert.equal(
    await env.DB.prepare(
      "SELECT count(*) n FROM event_audit WHERE action='signup_manually_added' AND actor_id=?",
    )
      .bind(organizer.id)
      .first("n"),
    4,
  );
  await assert.rejects(
    addManualSignup(env.DB, organizer, "manual-source", input),
    statusError(409),
  );
  await assert.rejects(
    changeSignup(env.DB, volunteer, "manual-source", "join"),
    statusError(409),
  );
  const newMedic = roster.find(({ name }) => name === "NewMedic P.")!;
  const auditCount = await env.DB.prepare(
    "SELECT count(*) n FROM event_audit",
  ).first("n");
  await assert.rejects(
    manageSignup(env.DB, organizer, newMedic.id, "manual-full", "", true),
    statusError(409),
  );
  assert.equal(
    await env.DB.prepare("SELECT status FROM signup WHERE id=?")
      .bind(newMedic.id)
      .first("status"),
    "confirmed",
  );
  assert.equal(
    await env.DB.prepare("SELECT count(*) n FROM event_audit").first("n"),
    auditCount,
  );
  await manageSignup(
    env.DB,
    organizer,
    newMedic.id,
    "manual-destination",
    "",
    true,
  );
  const moved = (
    await listRosters(env.DB, organizer, ["manual-destination"])
  )[0];
  assert.deepEqual(
    [
      moved.userId,
      moved.name,
      moved.category,
      moved.medicMark,
      moved.addedById,
    ],
    [null, "NewMedic P.", "new-volunteer", 1, organizer.id],
  );
  assert.notEqual(
    (await listPublicRosters(env.DB, volunteer, ["manual-source"])).version,
    publicRoster.version,
  );
  await manageSignup(env.DB, organizer, moved.id, undefined, "", true);
  assert.equal(
    (await listRosters(env.DB, organizer, ["manual-destination"])).length,
    0,
  );
  assert.equal(
    await env.DB.prepare("SELECT count(*) n FROM event_notification").first(
      "n",
    ),
    0,
  );
  const source = await findEvent(env.DB, "manual-source");
  await cancelEvent(env.DB, organizer, source.id, source.updatedAt, "", true);
  assert.equal(
    await env.DB.prepare(
      "SELECT count(*) n FROM signup WHERE event_id=? AND status='confirmed'",
    )
      .bind(source.id)
      .first("n"),
    0,
  );
  assert.equal(
    await env.DB.prepare("SELECT count(*) n FROM signup WHERE event_id=?")
      .bind(source.id)
      .first("n"),
    4,
  );
  await env.DB.prepare("DELETE FROM session WHERE id=?")
    .bind(organizer.sessionId)
    .run();
  await assert.rejects(
    addManualSignup(env.DB, organizer, "manual-destination", input),
    statusError(403),
  );
  assert.equal(
    await env.DB.prepare(
      "SELECT count(*) n FROM signup WHERE event_id='manual-destination'",
    ).first("n"),
    1,
  );
});

test("concurrent manual and account signups cannot take each other's reserved capacity", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("manual-viewer", "volunteer");
  await env.DB.prepare(
    `INSERT INTO event (id,type,starts_at,meeting_point,spots,min_medic_spots,min_new_volunteer_spots,created_by,created_at,updated_at)
    VALUES ('manual-race','patrol',?,'Point',2,1,0,?,0,0)`,
  )
    .bind(Date.now() + 86_400_000, organizer.id)
    .run();
  const attempts = await Promise.allSettled([
    addManualSignup(env.DB, organizer, "manual-race", {
      name: "General Person",
      medic: false,
      newVolunteer: false,
    }),
    changeSignup(env.DB, volunteer, "manual-race", "join"),
  ]);
  assert.equal(
    attempts.filter(({ status }) => status === "fulfilled").length,
    1,
  );
  const failure = attempts.find(({ status }) => status === "rejected");
  assert.ok(failure?.status === "rejected" && statusError(409)(failure.reason));
  await addManualSignup(env.DB, organizer, "manual-race", {
    name: "Medic Person",
    medic: true,
    newVolunteer: false,
  });
  const event = (await listEvents(env.DB, volunteer)).find(
    ({ id }) => id === "manual-race",
  )!;
  assert.deepEqual(
    [event.confirmed, event.medicConfirmed, event.newVolunteerConfirmed],
    [2, 1, 0],
  );
});

test("volunteers can unregister until the event's unregister window closes", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("window-volunteer", "volunteer");
  for (const id of ["window-open", "window-closed"]) {
    await env.DB.prepare(
      `INSERT INTO event (id,type,starts_at,meeting_point,spots,created_by,created_at,updated_at)
      VALUES (?,'orientation',?,'Point',8,?,0,0)`,
    )
      .bind(id, Date.now() + 86_400_000, organizer.id)
      .run();
    await changeSignup(env.DB, volunteer, id, "join");
  }
  await env.DB.prepare(
    "UPDATE event SET starts_at=? - CASE id WHEN 'window-open' THEN 600000 ELSE 2400000 END WHERE id IN ('window-open','window-closed')",
  )
    .bind(Date.now())
    .run();
  await changeSignup(env.DB, volunteer, "window-open", "cancel");
  await assert.rejects(
    changeSignup(env.DB, volunteer, "window-closed", "cancel"),
    { status: 409, message: "Unregistering has closed for this event." },
  );
});

test("organizers silently remove past account and name-only registrations", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("past-volunteer", "volunteer");
  for (const id of ["past-source", "future-destination"])
    await env.DB.prepare(
      `INSERT INTO event (id,type,starts_at,meeting_point,spots,created_by,created_at,updated_at)
      VALUES (?,'orientation',?,'Point',8,?,0,0)`,
    )
      .bind(id, Date.now() + 86_400_000, organizer.id)
      .run();
  await changeSignup(env.DB, volunteer, "past-source", "join");
  await addManualSignup(env.DB, organizer, "past-source", {
    name: "Past Attendee",
    medic: false,
    newVolunteer: false,
  });
  await env.DB.prepare(
    "UPDATE event SET starts_at=0,open=0,hidden=1 WHERE id='past-source'",
  ).run();
  const roster = await listRosters(env.DB, organizer, ["past-source"]);
  assert.equal(roster.length, 2);
  assert.equal(
    roster.find(({ userId }) => userId === volunteer.id)?.addedById,
    null,
  );
  for (const person of roster) {
    await assert.rejects(
      manageSignup(env.DB, volunteer, person.id, undefined, ""),
      statusError(403),
    );
    const removed = await manageSignup(
      env.DB,
      organizer,
      person.id,
      undefined,
      "",
      true,
    );
    assert.equal(removed.message, "Registration removed.");
    assert.equal(
      await env.DB.prepare("SELECT status FROM signup WHERE id=?")
        .bind(person.id)
        .first("status"),
      "cancelled",
    );
    assert.equal(
      await env.DB.prepare(
        "SELECT action FROM event_audit WHERE id=? AND actor_id=?",
      )
        .bind(removed.operation, organizer.id)
        .first("action"),
      "signup_removed",
    );
    await assert.rejects(
      manageSignup(env.DB, organizer, person.id, undefined, ""),
      statusError(404),
    );
  }
  assert.deepEqual(await listRosters(env.DB, organizer, ["past-source"]), []);
  assert.equal(
    await env.DB.prepare(
      "SELECT count(*) n FROM signup WHERE event_id='future-destination'",
    ).first("n"),
    0,
  );
  assert.equal(
    await env.DB.prepare("SELECT count(*) n FROM event_notification").first(
      "n",
    ),
    0,
  );
});

test("organizers add, edit, move and remove volunteers on closed, hidden and past events, while volunteers stay limited", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("anytime-volunteer", "volunteer");
  const day = 86_400_000;
  const states = [
    ["closed", day, 0, 0],
    ["hidden", day, 1, 1],
    ["private", day, 0, 1],
    ["past", -7 * day, 1, 0],
    ["past-private", -7 * day, 0, 1],
  ] as const;
  for (const [id, offset, open, hidden] of states)
    await env.DB.prepare(
      `INSERT INTO event (id,type,includes_orientation,starts_at,meeting_point,spots,
        min_medic_spots,min_new_volunteer_spots,max_new_volunteers,open,hidden,created_by,created_at,updated_at)
        VALUES (?,'patrol',1,?,'Point',4,0,0,1,?,?,?,0,0)`,
    )
      .bind(id, Date.now() + offset, open, hidden, organizer.id)
      .run();
  const plain = { name: "Plain Person", medic: false, newVolunteer: false };
  for (const [id] of states) {
    await assert.rejects(changeSignup(env.DB, volunteer, id, "join"));
    assert.equal(
      (await searchSignupCandidates(env.DB, organizer, id, "anytime")).length,
      1,
    );
    await addEventVolunteers(env.DB, organizer, id, [
      plain,
      { userId: volunteer.id },
    ]);
    const roster = await listRosters(env.DB, organizer, [id]);
    const manual = roster.find(({ userId }) => userId === null)!;
    const account = roster.find(({ userId }) => userId === volunteer.id)!;
    const change = { name: "Fixed Person", medic: true, newVolunteer: true };
    await assert.rejects(
      editManualSignup(
        env.DB,
        volunteer,
        manual.id,
        manual.signupVersion,
        change,
      ),
      statusError(403),
    );
    // People with accounts keep their own details, whatever the event's state.
    await assert.rejects(
      editManualSignup(
        env.DB,
        organizer,
        account.id,
        account.signupVersion,
        change,
      ),
      statusError(409),
    );
    await assert.rejects(
      env.DB.prepare("UPDATE signup SET manual_medic=1 WHERE id=?")
        .bind(account.id)
        .run(),
    );
    await editManualSignup(
      env.DB,
      organizer,
      manual.id,
      manual.signupVersion,
      change,
    );
    const edited = (await listRosters(env.DB, organizer, [id])).find(
      (person) => person.id === manual.id,
    )!;
    assert.deepEqual(
      [edited.fullName, edited.category, edited.medicMark],
      ["Fixed Person", "new-volunteer", 1],
    );
  }
  const manualOf = async (id: string) =>
    (await listRosters(env.DB, organizer, [id])).find(
      ({ userId }) => userId === null,
    )!;
  // Badge corrections aren't held to the places, upcoming or past.
  for (const id of ["closed", "past"]) {
    await addManualSignup(env.DB, organizer, id, plain);
    const second = (await listRosters(env.DB, organizer, [id])).find(
      ({ fullName }) => fullName === plain.name,
    )!;
    await editManualSignup(env.DB, organizer, second.id, second.signupVersion, {
      ...plain,
      newVolunteer: true,
    });
    await manageSignup(env.DB, organizer, second.id, undefined, "");
  }
  // Moves work between any two events, and only upcoming ones send email.
  for (const [from, to, emails] of [
    ["past", "past-private", 0],
    ["past-private", "closed", 1],
    ["closed", "past", 2],
  ] as const) {
    for (const person of await listRosters(env.DB, organizer, [to]))
      await manageSignup(env.DB, organizer, person.id, undefined, "");
    for (const person of await listRosters(env.DB, organizer, [from]))
      await manageSignup(env.DB, organizer, person.id, to, "", true);
    assert.deepEqual(await listRosters(env.DB, organizer, [from]), []);
    assert.equal((await listRosters(env.DB, organizer, [to])).length, 2);
    assert.equal(
      await env.DB.prepare("SELECT count(*) n FROM event_notification").first(
        "n",
      ),
      emails,
    );
  }
  // Cancelled events stay unavailable.
  const last = await manualOf("past");
  await env.DB.prepare("UPDATE event SET cancelled_at=1 WHERE id='past'").run();
  await assert.rejects(
    editManualSignup(env.DB, organizer, last.id, last.signupVersion, plain),
  );
  await assert.rejects(addManualSignup(env.DB, organizer, "past", plain));
});

test("organizers edit past events' details and add volunteers beyond their places, silently", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("past-volunteer", "volunteer");
  const day = 86_400_000;
  // Older than the reserved-place rules: fewer places than it reserves.
  await env.DB.prepare(
    `INSERT INTO event (id,type,includes_orientation,starts_at,meeting_point,spots,
      min_medic_spots,min_new_volunteer_spots,max_new_volunteers,open,hidden,created_by,created_at,updated_at)
      VALUES ('over','patrol',1,?,'Old point',4,2,2,2,1,0,?,0,0)`,
  )
    .bind(Date.now() + day, organizer.id)
    .run();
  const plain = { name: "Walk-in", medic: false, newVolunteer: false };
  await assert.rejects(
    addEventVolunteers(env.DB, organizer, "over", [plain]),
    statusError(409),
  );
  await env.DB.prepare("UPDATE event SET spots=1, starts_at=? WHERE id='over'")
    .bind(Date.now() - 7 * day)
    .run();
  await addEventVolunteers(env.DB, organizer, "over", [
    { userId: volunteer.id },
    plain,
    { ...plain, name: "New one", newVolunteer: true },
    { ...plain, name: "New two", newVolunteer: true },
    { ...plain, name: "New three", newVolunteer: true },
  ]);
  const roster = await listRosters(env.DB, organizer, ["over"]);
  assert.equal(roster.length, 5);
  // Badges on an over-full past roster can still be corrected.
  const walkIn = roster.find(({ fullName }) => fullName === "Walk-in")!;
  await editManualSignup(env.DB, organizer, walkIn.id, walkIn.signupVersion, {
    ...plain,
    medic: true,
  });

  const event = await findEvent(env.DB, "over");
  const input = {
    startsAt: new Date(event.startsAt - day).toISOString(),
    title: "Holiday patrol",
    endTime: "22:15",
    meetingPoint: "New point",
    meetingPointUrl: "https://example.org/map",
    spots: event.spots,
    open: false,
    hidden: true,
  };
  await assert.rejects(
    saveEvent(env.DB, volunteer, input, "over", event.updatedAt),
    statusError(403),
  );
  await assert.rejects(
    saveEvent(env.DB, organizer, input, "over", event.updatedAt + 1),
    statusError(409),
  );
  await assert.rejects(
    saveEvent(
      env.DB,
      organizer,
      { ...input, startsAt: new Date(Date.now() + day).toISOString() },
      "over",
      event.updatedAt,
    ),
    // Upcoming again, it has to fit its places.
    statusError(400),
  );
  // Asking for email changes nothing: the event is over.
  await saveEvent(env.DB, organizer, input, "over", event.updatedAt, true);
  const saved = await findEvent(env.DB, "over");
  assert.deepEqual(
    [saved.title, saved.endTime, saved.meetingPoint, saved.spots, saved.hidden],
    ["Holiday patrol", "22:15", "New point", 1, 1],
  );
  assert.equal(saved.startsAt, event.startsAt - day);
  assert.equal((await listRosters(env.DB, organizer, ["over"])).length, 5);
  assert.equal(
    await env.DB.prepare("SELECT count(*) n FROM event_notification").first(
      "n",
    ),
    0,
  );
});

test("organizers can go over an upcoming event's places once they confirm, and volunteers can't", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("limits-volunteer", "volunteer");
  for (const [id, spots, medics, newMax] of [
    ["full", 1, 0, 0],
    ["reserved", 3, 2, 3],
    ["few-new", 8, 0, 1],
    ["roomy", 8, 0, 4],
  ] as const)
    await env.DB.prepare(
      `INSERT INTO event (id,type,includes_orientation,starts_at,meeting_point,spots,
      min_medic_spots,min_new_volunteer_spots,max_new_volunteers,created_by,created_at,updated_at)
      VALUES (?,'patrol',1,?,'Point',?,?,0,?,?,0,0)`,
    )
      .bind(id, Date.now() + 86_400_000, spots, medics, newMax, organizer.id)
      .run();
  const person = (name: string, newVolunteer = false) => ({
    name,
    medic: false,
    newVolunteer,
  });
  const asks = (message: string) => (error: unknown) => {
    assert.ok(error instanceof RequestError);
    assert.deepEqual(
      [error.status, error.message, error.details],
      [409, message, { overLimits: true }],
    );
    return true;
  };
  const size = async (id: string) =>
    (await listRosters(env.DB, organizer, [id])).length;
  await addEventVolunteers(env.DB, organizer, "full", [person("First")]);
  await addEventVolunteers(env.DB, organizer, "reserved", [person("First")]);
  await addEventVolunteers(env.DB, organizer, "few-new", [
    person("First", true),
  ]);
  for (const [id, people, message] of [
    ["full", [person("Extra")], "This patrol is full (1 of 1 spots taken)."],
    ["reserved", [person("Extra")], "This would use spots saved for medics."],
    [
      "reserved",
      [person("A"), person("B"), person("C")],
      "This patrol has 1 spot left, and you're adding 3 people.",
    ],
    [
      "few-new",
      [person("Extra", true)],
      "This patrol takes up to 1 new volunteer, and this would make 2.",
    ],
  ] as const) {
    const before = await size(id);
    await assert.rejects(
      addEventVolunteers(env.DB, organizer, id, people),
      asks(message),
    );
    assert.equal(await size(id), before);
    await addEventVolunteers(env.DB, organizer, id, people, false, true);
    assert.equal(await size(id), before + people.length);
  }
  // Moving someone in asks the same way.
  await addEventVolunteers(env.DB, organizer, "roomy", [person("Mover")]);
  const [mover] = await listRosters(env.DB, organizer, ["roomy"]);
  await assert.rejects(
    manageSignup(env.DB, organizer, mover.id, "full", ""),
    asks("This patrol is full (2 of 1 spots taken)."),
  );
  assert.equal(await size("roomy"), 1);
  await manageSignup(env.DB, organizer, mover.id, "full", "", false, true);
  assert.deepEqual([await size("roomy"), await size("full")], [0, 3]);
  // An event over its places can still be edited.
  const full = await findEvent(env.DB, "full");
  await saveEvent(
    env.DB,
    organizer,
    {
      startsAt: new Date(full.startsAt).toISOString(),
      meetingPoint: "New point",
      meetingPointUrl: "",
      spots: 2,
      open: true,
      hidden: false,
    },
    "full",
    full.updatedAt,
  );
  assert.equal((await findEvent(env.DB, "full")).spots, 2);
  // Volunteers never can, however they ask.
  for (const id of ["full", "reserved"]) {
    await assert.rejects(
      changeSignup(env.DB, volunteer, id, "join"),
      statusError(409),
    );
    await assert.rejects(
      addEventVolunteers(
        env.DB,
        volunteer,
        id,
        [{ userId: volunteer.id }],
        false,
        true,
      ),
      statusError(403),
    );
  }
});

test("a patrol ended or dated by mistake can become current or upcoming again", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("mistake-volunteer", "volunteer");
  const hour = 3_600_000;
  const now = Date.parse("2026-12-26T05:00:00Z");
  const ended = vancouverInput(now - hour).slice(11);
  const later = vancouverInput(now + hour).slice(11);
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  try {
    const input = {
      startsAt: new Date(now - 2 * hour).toISOString(),
      endTime: later,
      meetingPoint: "Hall",
      meetingPointUrl: "",
      open: true,
      hidden: false,
      spots: 12,
    };
    await saveEvent(env.DB, organizer, input);
    const [{ id }] = await listEvents(env.DB, organizer);
    await addEventVolunteers(env.DB, organizer, id, [{ userId: volunteer.id }]);
    const save = async (change: object) =>
      saveEvent(
        env.DB,
        organizer,
        { ...input, ...change },
        id,
        (await findEvent(env.DB, id)).updatedAt,
        true,
      );
    const view = async () =>
      (await listEvents(env.DB, organizer, undefined, "manage-past")).length
        ? "past"
        : "current";
    const emails = () =>
      env.DB.prepare("SELECT count(*) n FROM event_notification").first("n");
    // An end time that has already passed, then the right one.
    await save({ endTime: ended });
    assert.equal(await view(), "past");
    await save({ endTime: later });
    assert.equal(await view(), "current");
    assert.equal(await emails(), 0);
    // The wrong date, then the right one: volunteers hear about the new date.
    await save({ endTime: ended });
    await save({ startsAt: new Date(now - 200 * hour).toISOString() });
    assert.equal(await view(), "past");
    assert.equal(await emails(), 0);
    await save({ startsAt: new Date(now + 48 * hour).toISOString() });
    assert.equal(await view(), "current");
    assert.equal(await emails(), 1);
  } finally {
    clock.mockRestore();
  }
});

test("organizer staged additions search eligible accounts and commit mixed lists atomically", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("staged-volunteer", "volunteer");
  const inactive = await manualRosterActor("staged-inactive", "volunteer");
  const newVolunteer = await manualRosterActor("staged-new", "volunteer");
  await env.DB.batch([
    env.DB.prepare("UPDATE volunteer_status SET active=0 WHERE user_id=?").bind(
      inactive.id,
    ),
    env.DB.prepare(
      "UPDATE volunteer_status SET patrol_approved=0 WHERE user_id=?",
    ).bind(newVolunteer.id),
    env.DB.prepare(
      `INSERT INTO event (id,type,includes_orientation,starts_at,meeting_point,spots,
      min_medic_spots,min_new_volunteer_spots,max_new_volunteers,created_by,created_at,updated_at)
      VALUES ('staged-event','patrol',1,?,'Point',4,1,1,2,?,0,0)`,
    ).bind(Date.now() + 86_400_000, organizer.id),
  ]);
  await env.DB.prepare(
    "UPDATE event SET starts_at=0,open=0,hidden=1 WHERE id='staged-event'",
  ).run();
  await assert.rejects(
    changeSignup(env.DB, volunteer, "staged-event", "join"),
    statusError(409),
  );
  // The database also keeps self-registration closed, even for an organizer.
  await assert.rejects(
    env.DB.prepare(
      "INSERT INTO signup (id,event_id,user_id,created_at,updated_at) VALUES ('past-self','staged-event',?,0,0)",
    )
      .bind(organizer.id)
      .run(),
    /signup_not_eligible/,
  );
  await assert.rejects(
    searchSignupCandidates(env.DB, volunteer, "staged-event", "staged"),
    statusError(403),
  );
  const candidates = await searchSignupCandidates(
    env.DB,
    organizer,
    "staged-event",
    "staged",
  );
  assert.deepEqual(
    candidates.map(({ id }) => id),
    [newVolunteer.id, volunteer.id],
  );
  assert.equal(candidates[0].category, "new-volunteer");
  assert.deepEqual(Object.keys(candidates[0]).sort(), [
    "category",
    "developerLabel",
    "directorLabel",
    "id",
    "medicMark",
    "name",
    "operations",
    "role",
    "teamLead",
  ]);
  assert.deepEqual(
    (
      await searchSignupCandidates(
        env.DB,
        organizer,
        "staged-event",
        "staged",
        [volunteer.id],
      )
    ).map(({ id }) => id),
    [newVolunteer.id],
  );

  const manual = { name: "Medic Person", medic: true, newVolunteer: false };
  await env.DB.prepare(
    "UPDATE event SET cancelled_at=1 WHERE id='staged-event'",
  ).run();
  assert.deepEqual(
    await searchSignupCandidates(env.DB, organizer, "staged-event", "staged"),
    [],
  );
  await assert.rejects(
    addEventVolunteers(env.DB, organizer, "staged-event", [manual]),
    statusError(403),
  );
  await env.DB.prepare(
    "UPDATE event SET cancelled_at=NULL WHERE id='staged-event'",
  ).run();
  await assert.rejects(
    addEventVolunteers(env.DB, volunteer, "staged-event", [manual]),
    statusError(403),
  );
  await assert.rejects(
    addEventVolunteers(env.DB, organizer, "staged-event", [
      { ...manual, name: " " },
    ]),
    statusError(400),
  );
  await assert.rejects(
    addEventVolunteers(env.DB, organizer, "staged-event", [
      { userId: volunteer.id },
      { userId: volunteer.id },
    ]),
    statusError(400),
  );
  await assert.rejects(
    addEventVolunteers(env.DB, organizer, "staged-event", [
      manual,
      { userId: inactive.id },
    ]),
    statusError(409),
  );
  // Only upcoming events hold organizers to their places.
  await env.DB.prepare("UPDATE event SET starts_at=? WHERE id='staged-event'")
    .bind(Date.now() + 86_400_000)
    .run();
  // Category restrictions are not total-capacity errors when the batch fits.
  for (const [isNewVolunteer, message] of [
    [false, "This would use spots saved for medics and new volunteers."],
    [true, "This patrol takes up to 2 new volunteers, and this would make 3."],
  ] as const)
    await assert.rejects(
      addEventVolunteers(
        env.DB,
        organizer,
        "staged-event",
        ["First", "Second", "Third"].map((name) => ({
          name,
          medic: false,
          newVolunteer: isNewVolunteer,
        })),
      ),
      { status: 409, message },
    );
  // Total capacity is insufficient even if a reserved-place guard fires first;
  // neither earlier rows nor audits survive.
  await assert.rejects(
    addEventVolunteers(env.DB, organizer, "staged-event", [
      manual,
      { userId: volunteer.id },
      { ...manual, name: "Fourth" },
      { ...manual, name: "Fifth" },
      { userId: newVolunteer.id },
      { ...manual, name: "  " },
    ]),
    {
      status: 409,
      message: "This patrol has 4 spots left, and you're adding 5 people.",
    },
  );
  assert.equal(
    await env.DB.prepare("SELECT count(*) n FROM signup").first("n"),
    0,
  );
  assert.equal(
    await env.DB.prepare("SELECT count(*) n FROM event_audit").first("n"),
    0,
  );

  await addEventVolunteers(env.DB, organizer, "staged-event", [
    { userId: volunteer.id },
    manual,
    { userId: newVolunteer.id },
    { ...manual, name: "  " },
  ]);
  const roster = await listRosters(env.DB, organizer, ["staged-event"]);
  assert.equal(roster.length, 3);
  assert.ok(roster.every(({ addedById }) => addedById === organizer.id));
  assert.deepEqual(roster.map(({ category }) => category).sort(), [
    "medic",
    "new-volunteer",
    "outreach-volunteer",
  ]);
  assert.equal(
    await env.DB.prepare("SELECT count(*) n FROM event_audit").first("n"),
    1,
  );
  assert.deepEqual(
    await searchSignupCandidates(env.DB, organizer, "staged-event", "staged"),
    [],
  );
  await assert.rejects(
    addEventVolunteers(env.DB, organizer, "staged-event", [
      manual,
      { userId: volunteer.id },
    ]),
    {
      status: 409,
      message:
        "A selected volunteer is already registered or is no longer eligible for this event. Remove them or search again. No volunteers were added.",
    },
  );
  await assert.rejects(
    addEventVolunteers(env.DB, organizer, "staged-event", [
      manual,
      { ...manual, name: "Last" },
      { ...manual, name: "  " },
    ]),
    {
      status: 409,
      message: "This patrol has 1 spot left, and you're adding 2 people.",
    },
  );
  const attempts = await Promise.allSettled([
    addEventVolunteers(env.DB, organizer, "staged-event", [manual]),
    addEventVolunteers(env.DB, organizer, "staged-event", [manual]),
  ]);
  assert.equal(
    attempts.filter(({ status }) => status === "fulfilled").length,
    1,
  );
  const failure = attempts.find(({ status }) => status === "rejected");
  assert.ok(failure?.status === "rejected");
  assert.equal(failure.reason.status, 409);
  assert.equal(
    failure.reason.message,
    "This patrol is full (4 of 4 spots taken).",
  );
  await env.DB.prepare("DELETE FROM session WHERE id=?")
    .bind(organizer.sessionId)
    .run();
  assert.deepEqual(
    await searchSignupCandidates(env.DB, organizer, "staged-event", "staged"),
    [],
  );
  await assert.rejects(
    addEventVolunteers(env.DB, organizer, "staged-event", [manual]),
    statusError(403),
  );
  assert.equal(
    (await listRosters(env.DB, organizer, ["staged-event"])).length,
    4,
  );
});

test.each(["search", "add"] as const)(
  "organizer %s allows a booked new volunteer into another patrol's last available spot",
  async (action) => {
    const organizer = await manualRosterActor("manual-organizer", "organizer");
    const volunteer = {
      ...(await manualRosterActor("booked-new-volunteer", "volunteer")),
      patrolApproved: false,
    };
    await env.DB.prepare(
      "UPDATE volunteer_status SET patrol_approved=0 WHERE user_id=?",
    )
      .bind(volunteer.id)
      .run();
    for (const id of ["first-patrol", "second-patrol"])
      await env.DB.prepare(
        `INSERT INTO event (id,type,includes_orientation,starts_at,meeting_point,spots,
        min_medic_spots,min_new_volunteer_spots,max_new_volunteers,created_by,created_at,updated_at)
        VALUES (?,'patrol',1,?,'Point',10,2,2,4,?,0,0)`,
      )
        .bind(id, Date.now() + 86_400_000, organizer.id)
        .run();
    await changeSignup(env.DB, volunteer, "first-patrol", "join");
    // Mirror the reported event: 9/10 filled, including two new volunteers and
    // four medics. The last place is available to another new volunteer.
    await addEventVolunteers(env.DB, organizer, "second-patrol", [
      ...Array.from({ length: 4 }, (_, index) => ({
        name: `Medic ${index}`,
        medic: true,
        newVolunteer: false,
      })),
      ...Array.from({ length: 2 }, (_, index) => ({
        name: `New ${index}`,
        medic: false,
        newVolunteer: true,
      })),
      ...Array.from({ length: 3 }, (_, index) => ({
        name: `General ${index}`,
        medic: false,
        newVolunteer: false,
      })),
    ]);
    const target = (await listEvents(env.DB, organizer)).find(
      ({ id }) => id === "second-patrol",
    )!;
    assert.deepEqual(
      [target.confirmed, target.newVolunteerConfirmed, target.medicConfirmed],
      [9, 2, 4],
    );

    if (action === "search") {
      const candidates = await searchSignupCandidates(
        env.DB,
        organizer,
        target.id,
        volunteer.id,
      );
      assert.deepEqual(
        candidates.map(({ id }) => id),
        [volunteer.id],
      );
      assert.equal(candidates[0].category, "new-volunteer");
      assert.deepEqual(
        await searchSignupCandidates(
          env.DB,
          organizer,
          target.id,
          volunteer.id,
          [volunteer.id],
        ),
        [],
      );
    } else {
      await addEventVolunteers(env.DB, organizer, target.id, [
        { userId: volunteer.id },
      ]);
      const registrations = await env.DB.prepare(
        "SELECT event_id FROM signup WHERE user_id=? AND status='confirmed' ORDER BY event_id",
      )
        .bind(volunteer.id)
        .all<{ event_id: string }>();
      assert.deepEqual(
        registrations.results.map(({ event_id }) => event_id),
        ["first-patrol", "second-patrol"],
      );
      assert.equal(
        (await listRosters(env.DB, organizer, [target.id])).length,
        10,
      );
      assert.deepEqual(
        await searchSignupCandidates(
          env.DB,
          organizer,
          target.id,
          volunteer.id,
        ),
        [],
      );
      await assert.rejects(
        addEventVolunteers(env.DB, organizer, target.id, [
          { userId: volunteer.id },
        ]),
        statusError(409),
      );
    }
  },
);

test("development application shortcuts preserve snapshots and advance without emails or patrol approval", async () => {
  const actor = await draftActor();
  await assert.rejects(
    completeLocalApplicationStep(env.DB, actor, "naloxone"),
    statusError(409),
  );
  await completeLocalApplicationStep(env.DB, actor, "form");
  const original = await loadSubmittedApplication(env.DB, actor.id);
  assert.ok(original);
  await assert.rejects(
    completeLocalApplicationStep(env.DB, actor, "review"),
    statusError(409),
  );
  await completeLocalApplicationStep(env.DB, actor, "naloxone");
  // Discord connection is temporarily disabled.
  // await assert.rejects(
  //   completeLocalApplicationStep(env.DB, actor, "review"),
  //   statusError(409),
  // );
  // await completeLocalApplicationStep(env.DB, actor, "discord");
  await completeLocalApplicationStep(env.DB, actor, "review");
  const progress = await loadApplicationProgress(env.DB, actor.id);
  assert.ok(isApplicationComplete(progress));
  assert.ok(progress.applicationApprovedAt);
  const auditCount = await env.DB.prepare(
    "SELECT count(*) FROM audit_log",
  ).first("count(*)");
  assert.equal(progress.discordCompletedAt, null);
  for (const step of ["form", "naloxone", /* "discord", */ "review"] as const)
    await completeLocalApplicationStep(env.DB, actor, step);
  assert.deepEqual(await loadApplicationProgress(env.DB, actor.id), progress);
  assert.deepEqual(await loadSubmittedApplication(env.DB, actor.id), original);
  assert.equal(
    await env.DB.prepare("SELECT count(*) FROM audit_log").first("count(*)"),
    auditCount,
  );
  assert.deepEqual(
    await env.DB.prepare(
      `SELECT u.role, v.patrol_approved FROM user u
       JOIN volunteer_status v ON v.user_id=u.id WHERE u.id=?`,
    )
      .bind(actor.id)
      .first(),
    { role: "volunteer", patrol_approved: 0 },
  );
  for (const table of [
    "event_notification",
    "application_submission_notification",
  ])
    assert.equal(
      await env.DB.prepare(`SELECT count(*) FROM ${table}`).first("count(*)"),
      0,
    );
});

test("concurrent D1 registrations preserve both reservations; cancellations and failed organizer moves are atomic", async () => {
  const organizer = {
    ...(await draftActor("organizer")),
    role: "organizer" as const,
    applicationSubmitted: true,
    active: true,
    applicationApproved: true,
  };
  await env.DB.prepare(
    "UPDATE user SET role='organizer' WHERE id='organizer'",
  ).run();
  await env.DB.batch(
    ["history", "target", "source"].map((id) =>
      env.DB.prepare(
        `INSERT INTO event
    (id,type,starts_at,meeting_point,spots,created_by,created_at,updated_at)
    VALUES (?, 'orientation', ?, 'Point', ?, 'organizer',0,0)`,
      ).bind(
        id,
        id === "history" ? 0 : Date.now() + 86_400_000,
        id === "target" ? 5 : 8,
      ),
    ),
  );
  const people: Actor[] = [];
  for (const id of [
    "general-1",
    "general-2",
    "new-volunteer-1",
    "new-volunteer-2",
    "new-volunteer-3",
    "medic-1",
    "medic-2",
    "medic-3",
  ]) {
    const actor = {
      ...(await draftActor(id)),
      applicationSubmitted: true,
      applicationComplete: true,
      naloxoneCompleted: true,
      naloxoneCompletedAt: 0,
      active: true,
      applicationApproved: true,
      patrolApproved: !id.startsWith("new-volunteer"),
    };
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO profile (user_id,first_name,last_name,preferred_name,phone,birth_date,emergency_contact_name,
        emergency_contact_phone,emergency_contact_relationship,heard_about_us,motivation,teams,medical_certification,training_experience,registered_at,updated_at)
        VALUES (?, 'Alice', 'PrivateSurname', ' Ally ', 'PRIVATE PHONE','2000-01-01','PRIVATE CONTACT','555','Friend','Friend','Help',?,'PRIVATE CERT','None',0,0)`,
      ).bind(id, id.startsWith("medic") ? '["medic"]' : "[]"),
      env.DB.prepare(
        "INSERT INTO volunteer_status (user_id,registration_approved,patrol_approved,approved_by,approved_at,updated_at) VALUES (?,1,?,'organizer',0,0)",
      ).bind(id, Number(actor.patrolApproved)),
    ]);
    people.push(actor);
  }
  const generals = await Promise.allSettled(
    people
      .slice(0, 2)
      .map((actor) => changeSignup(env.DB, actor, "target", "join")),
  );
  assert.equal(
    generals.filter((result) => result.status === "fulfilled").length,
    1,
  );
  const reserved = await Promise.allSettled(
    people
      .slice(2)
      .map((actor) => changeSignup(env.DB, actor, "target", "join")),
  );
  assert.equal(
    reserved.filter((result) => result.status === "fulfilled").length,
    4,
  );
  const target = (
    await listEvents(env.DB, people[0], undefined, "volunteer")
  ).find((row) => row.id === "target")!;
  assert.deepEqual(
    [target.confirmed, target.medicConfirmed, target.newVolunteerConfirmed],
    [5, 2, 2],
  );
  const registeredAt = Date.parse("2026-01-02T03:04:05.000Z");
  await env.DB.prepare(
    "UPDATE signup SET created_at=?, updated_at=? WHERE event_id='target' AND status='confirmed'",
  )
    .bind(registeredAt, registeredAt + 3_600_000)
    .run();
  const roster = await listPublicRosters(env.DB, people[0], [
    "target",
    "history",
    ...Array.from({ length: 98 }, (_, index) => `unlisted-${index}`),
  ]);
  assert.equal(roster.people.length, 5);
  assert.ok(
    roster.people.every(
      (row) =>
        row.name === "Ally P." &&
        Object.keys(row).sort().join() ===
          "category,eventId,medicMark,name,teamLead",
    ),
  );
  assert.doesNotMatch(
    JSON.stringify(roster),
    /PRIVATE|PrivateSurname|medic-[123]|general-[12]/,
  );
  await assert.rejects(
    listPublicRosters(env.DB, { ...people[0], applicationApproved: false }, [
      "target",
    ]),
    statusError(403),
  );
  await assert.rejects(
    listRosters(env.DB, people[0], ["target"]),
    statusError(403),
  );
  for (const [preferredName, expectedName] of [
    [" AJ ", "AJ P."],
    ["  ", "Alice P."],
    ["", "Alice P."],
    [" Ally ", "Ally P."],
  ]) {
    await env.DB.prepare("UPDATE profile SET preferred_name=?")
      .bind(preferredName)
      .run();
    const publicRoster = await listPublicRosters(env.DB, people[0], ["target"]);
    assert.ok(publicRoster.people.every(({ name }) => name === expectedName));
    assert.equal(
      publicRoster.version === roster.version,
      expectedName === "Ally P.",
    );
    const organizerRoster = await listRosters(env.DB, organizer, ["target"]);
    assert.equal(organizerRoster.length, 5);
    assert.ok(organizerRoster.every(({ name }) => name === expectedName));
    assert.ok(
      organizerRoster.every(
        ({ fullName }) => fullName === "Alice PrivateSurname",
      ),
    );
    assert.ok(
      organizerRoster.every((row) => row.registeredAt === registeredAt),
    );
    assert.doesNotMatch(
      JSON.stringify(organizerRoster),
      /PRIVATE|firstName|lastName|preferredName|legacyName/,
    );
  }
  const general = people[generals[0].status === "rejected" ? 0 : 1];
  const bookedGeneral = people[generals[0].status === "fulfilled" ? 0 : 1];
  // Same signup, abbreviated name and category: reassignment must still change
  // the opaque version, never the safe projection or expose either identity.
  await env.DB.prepare(
    "UPDATE signup SET user_id=? WHERE event_id='target' AND user_id=? AND status='confirmed'",
  )
    .bind(general.id, bookedGeneral.id)
    .run();
  const swapped = await listPublicRosters(env.DB, people[0], ["target"]);
  assert.deepEqual(swapped.people, roster.people);
  assert.notEqual(swapped.version, roster.version);
  await env.DB.prepare(
    "UPDATE signup SET user_id=? WHERE event_id='target' AND user_id=? AND status='confirmed'",
  )
    .bind(bookedGeneral.id, general.id)
    .run();
  const medic = people.find(
    (_actor, index) => index >= 5 && reserved[index - 2].status === "fulfilled",
  )!;
  await changeSignup(env.DB, medic, "target", "cancel");
  await changeSignup(env.DB, general, "source", "join");
  const source = await env.DB.prepare(
    "SELECT id FROM signup WHERE event_id='source' AND status='confirmed'",
  ).first<string>("id");
  const mover = await manualRosterActor("manual-organizer", "organizer");
  const audits = await env.DB.prepare(
    "SELECT count(*) n FROM event_audit",
  ).first<number>("n");
  await assert.rejects(
    manageSignup(env.DB, mover, source!, "target", "", true),
    (error: unknown) =>
      error instanceof RequestError &&
      error.status === 409 &&
      error.details?.overLimits === true,
  );
  assert.equal(
    await env.DB.prepare("SELECT status FROM signup WHERE id=?")
      .bind(source)
      .first("status"),
    "confirmed",
  );
  assert.equal(
    await env.DB.prepare("SELECT count(*) n FROM event_audit").first("n"),
    audits,
  );
  assert.equal(
    await env.DB.prepare("SELECT count(*) n FROM event_notification").first(
      "n",
    ),
    0,
  );
  await changeSignup(env.DB, medic, "target", "join");
  const newVolunteer = people.find(
    (_actor, index) =>
      index >= 2 && index < 5 && reserved[index - 2].status === "fulfilled",
  )!;
  await changeSignup(env.DB, newVolunteer, "target", "cancel");
  await assert.rejects(
    changeSignup(env.DB, general, "target", "join"),
    statusError(409),
  );
  await changeSignup(env.DB, newVolunteer, "target", "join");
});

test("public and organizer rosters share earliest-registration-first order with stable ties", async () => {
  const organizer: Actor = {
    ...(await draftActor("organizer")),
    role: "organizer",
    applicationSubmitted: true,
    active: true,
    applicationApproved: true,
  };
  await env.DB.prepare(
    "UPDATE user SET role='organizer' WHERE id='organizer'",
  ).run();
  const registrations = [
    { id: "z-signup", userId: "Zoe", registeredAt: 1000 },
    { id: "b-signup", userId: "Yara", registeredAt: 2000 },
    { id: "c-signup", userId: "Bella", registeredAt: 2000 },
    { id: "a-signup", userId: "Alice", registeredAt: 3000 },
  ];
  const volunteers: Actor[] = [];
  for (const { userId } of registrations) {
    volunteers.push({
      ...(await draftActor(userId)),
      applicationSubmitted: true,
      applicationComplete: true,
      naloxoneCompleted: true,
      active: true,
      applicationApproved: true,
      patrolApproved: true,
    });
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO profile (user_id,first_name,last_name,preferred_name,phone,birth_date,
        emergency_contact_name,emergency_contact_phone,emergency_contact_relationship,heard_about_us,
        motivation,teams,medical_certification,training_experience,registered_at,naloxone_completed_at,updated_at)
        VALUES (?,?,'Volunteer','','555','2000-01-01','Contact','555','Friend','Friend','Help','[]','None','None',0,0,0)`,
      ).bind(userId, userId),
      env.DB.prepare(
        `INSERT INTO volunteer_status (user_id,registration_approved,patrol_approved,approved_by,approved_at,updated_at)
        VALUES (?,1,1,'organizer',0,0)`,
      ).bind(userId),
    ]);
  }
  for (const eventId of ["target", "other"])
    await env.DB.prepare(
      `INSERT INTO event (id,type,starts_at,meeting_point,spots,created_by,created_at,updated_at)
      VALUES (?,'patrol',?,'Meeting point',8,'organizer',0,0)`,
    )
      .bind(eventId, Date.now() + 86_400_000)
      .run();
  for (const { id, userId, registeredAt } of [...registrations].reverse())
    await env.DB.prepare(
      `INSERT INTO signup (id,event_id,user_id,created_at,updated_at)
      VALUES (?,'target',?,?,?)`,
    )
      .bind(id, userId, registeredAt, 10_000 - registeredAt)
      .run();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO signup (id,event_id,user_id,created_at,updated_at) VALUES ('other-signup','other','Alice',0,0)",
    ),
    env.DB.prepare(
      "INSERT INTO signup (id,event_id,user_id,status,created_at,updated_at) VALUES ('cancelled','target','Zoe','cancelled',0,0)",
    ),
  ]);
  const viewer = volunteers[0];
  const eventIds = ["target", "other"];
  const organizerRoster = await listRosters(env.DB, organizer, eventIds);
  const publicRoster = await listPublicRosters(env.DB, viewer, eventIds);
  const target = organizerRoster.filter(({ eventId }) => eventId === "target");
  assert.deepEqual(
    target.map(({ userId, registeredAt }) => ({ userId, registeredAt })),
    registrations.map(({ userId, registeredAt }) => ({ userId, registeredAt })),
  );
  assert.deepEqual(
    publicRoster.people,
    organizerRoster.map(({ eventId, name, category, medicMark, teamLead }) => ({
      eventId,
      name,
      category,
      medicMark,
      teamLead,
    })),
  );
  // Rejoining creates a fresh registration, placing the volunteer at the end.
  await changeSignup(env.DB, viewer, "target", "cancel");
  await changeSignup(env.DB, viewer, "target", "join");
  const after = await listRosters(env.DB, organizer, ["target"]);
  assert.deepEqual(
    after.map(({ userId }) => userId),
    ["Yara", "Bella", "Alice", "Zoe"],
  );
  assert.deepEqual(
    (await listPublicRosters(env.DB, viewer, ["target"])).people.map(
      ({ name }) => name,
    ),
    after.map(({ name }) => name),
  );
  assert.notEqual(
    (await listPublicRosters(env.DB, viewer, eventIds)).version,
    publicRoster.version,
  );
});

test("ending the new volunteer status recolours existing signups consistently", async () => {
  const actors: Actor[] = [];
  for (const id of ["organizer", "blue", "attended", "green", "red"]) {
    const actor: Actor = {
      ...(await draftActor(id)),
      role: id === "organizer" ? "organizer" : "volunteer",
      applicationSubmitted: true,
      applicationComplete: true,
      naloxoneCompleted: true,
      active: true,
      applicationApproved: true,
    };
    if (id === "organizer")
      await env.DB.prepare("UPDATE user SET role='organizer' WHERE id=?")
        .bind(id)
        .run();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO profile (user_id,first_name,last_name,preferred_name,phone,birth_date,
        emergency_contact_name,emergency_contact_phone,emergency_contact_relationship,heard_about_us,
        motivation,teams,medical_certification,training_experience,registered_at,naloxone_completed_at,updated_at)
        VALUES (?,?,'Volunteer',?,'555','2000-01-01','Contact','555','Friend','Friend','Help',?,'None','None',0,0,0)`,
      ).bind(id, id, id, id === "red" ? '["medic"]' : '["outreach"]'),
      env.DB.prepare(
        "INSERT INTO volunteer_status (user_id,registration_approved,updated_at) VALUES (?,1,0)",
      ).bind(id),
    ]);
    actors.push(actor);
  }
  const [organizer, ...volunteers] = actors;
  for (const id of ["history", "november-patrol", "other-orientation"])
    await env.DB.prepare(
      `INSERT INTO event (id,type,starts_at,meeting_point,spots,created_by,created_at,updated_at)
      VALUES (?,'orientation',?,'Meeting point',8,'organizer',0,0)`,
    )
      .bind(id, id === "history" ? 0 : Date.now() + 86_400_000)
      .run();
  for (const actor of volunteers)
    await changeSignup(env.DB, actor, "november-patrol", "join");
  const before = await listPublicRosters(env.DB, organizer, [
    "november-patrol",
  ]);
  assert.deepEqual(
    before.people.map(({ category }) => category),
    Array(4).fill("new-volunteer"),
  );

  const attendedEvents = await listEvents(env.DB, volunteers[1]);
  assert.ok(
    attendedEvents.find(({ id }) => id === "other-orientation")!
      .availableSpots > 0,
  );
  await changeSignup(env.DB, volunteers[1], "other-orientation", "join");

  for (const userId of ["green", "red"])
    await setOgVolunteer(env.DB, organizer, {
      userId,
      version: 0,
      og: true,
    });
  const target = (await listEvents(env.DB, organizer)).find(
    ({ id }) => id === "november-patrol",
  )!;
  assert.deepEqual(
    [target.confirmed, target.newVolunteerConfirmed, target.medicConfirmed],
    [4, 2, 1],
  );
  const publicRoster = await listPublicRosters(env.DB, organizer, [target.id]);
  assert.notEqual(publicRoster.version, before.version);
  const expected = {
    blue: "new-volunteer",
    attended: "new-volunteer",
    green: "outreach-volunteer",
    red: "medic",
  };
  const roster = await listRosters(env.DB, organizer, [target.id]);
  assert.deepEqual(
    Object.fromEntries(
      roster.map(({ userId, category }) => [userId, category]),
    ),
    expected,
  );
  const listed = (await listVolunteers(env.DB, organizer)).rows.filter(
    ({ id }) => id !== organizer.id,
  );
  assert.deepEqual(
    Object.fromEntries(listed.map(({ id, category }) => [id, category])),
    expected,
  );
  assert.deepEqual(
    publicRoster.people.map(({ category }) => category).sort(),
    Object.values(expected).sort(),
  );

  const red = { ...volunteers[3], patrolApproved: true };
  assert.equal(
    (await listEvents(env.DB, red)).find(({ id }) => id === "other-orientation")
      ?.medicEligible,
    1,
  );
  await changeSignup(env.DB, red, "other-orientation", "join");
  await env.DB.prepare(
    "UPDATE profile SET teams='[\"outreach\"]' WHERE user_id='red'",
  ).run();
  assert.equal(
    (await listRosters(env.DB, organizer, [target.id])).find(
      ({ userId }) => userId === "red",
    )?.category,
    "outreach-volunteer",
  );
  assert.notEqual(
    (await listPublicRosters(env.DB, organizer, [target.id])).version,
    publicRoster.version,
  );
});

test("new medic marks require application approval and team selection without satisfying medic reservations", async () => {
  const actors = new Map<string, Actor>();
  for (const [id, approved, patrol, teams] of [
    ["organizer", true, false, ["outreach"]],
    ["new-medic", true, false, ["medic"]],
    ["new-outreach", true, false, ["outreach"]],
    ["outreach", true, true, ["outreach"]],
    ["eligible-medic", true, true, ["medic"]],
    ["pending-medic", false, false, ["medic"]],
    ["pending-outreach", false, false, ["outreach"]],
  ] as const) {
    const actor: Actor = {
      ...(await draftActor(id)),
      role: id === "organizer" ? "organizer" : "volunteer",
      applicationSubmitted: true,
      applicationComplete: true,
      naloxoneCompleted: true,
      active: true,
      applicationApproved: approved,
      patrolApproved: patrol,
    };
    if (id === "organizer")
      await env.DB.prepare("UPDATE user SET role='organizer' WHERE id=?")
        .bind(id)
        .run();
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO profile (user_id,first_name,last_name,preferred_name,phone,birth_date,
        emergency_contact_name,emergency_contact_phone,emergency_contact_relationship,heard_about_us,
        motivation,teams,medical_certification,training_experience,registered_at,naloxone_completed_at,updated_at)
        VALUES (?,?,'Volunteer','','555','2000-01-01','Contact','555','Friend','Friend','Help',?,'None','None',0,0,0)`,
      ).bind(id, id, JSON.stringify(teams)),
      env.DB.prepare(
        `INSERT INTO volunteer_status
        (user_id,registration_approved,patrol_approved,approved_by,approved_at,updated_at)
        VALUES (?,?,?,'organizer',0,0)`,
      ).bind(id, Number(approved), Number(patrol)),
    ]);
    actors.set(id, actor);
  }
  const organizer = actors.get("organizer")!;
  const newMedic = actors.get("new-medic")!;
  const outreach = actors.get("outreach")!;
  await env.DB.prepare(
    `INSERT INTO event (id,type,starts_at,meeting_point,spots,created_by,created_at,updated_at)
    VALUES ('reserved','orientation',?,'Meeting point',4,'organizer',0,0)`,
  )
    .bind(Date.now() + 86_400_000)
    .run();
  await changeSignup(env.DB, newMedic, "reserved", "join");
  await changeSignup(env.DB, actors.get("new-outreach")!, "reserved", "join");

  const registrations = await listRosters(env.DB, organizer, ["reserved"]);
  assert.deepEqual(
    registrations.map(({ userId, category, medicMark, patrolApproved }) => ({
      userId,
      category,
      medicMark,
      patrolApproved,
    })),
    [
      {
        userId: "new-medic",
        category: "new-volunteer",
        medicMark: 1,
        patrolApproved: 0,
      },
      {
        userId: "new-outreach",
        category: "new-volunteer",
        medicMark: 0,
        patrolApproved: 0,
      },
    ],
  );
  const before = await listPublicRosters(env.DB, organizer, ["reserved"]);
  assert.equal(
    before.people.find(({ name }) => name === "new-medic V.")?.medicMark,
    1,
  );
  const directory = (await listVolunteers(env.DB, organizer)).rows;
  assert.equal(directory.find(({ id }) => id === "new-medic")?.medicMark, 1);
  assert.equal(
    directory.find(({ id }) => id === "eligible-medic")?.medicMark,
    1,
  );
  assert.equal(
    directory.find(({ id }) => id === "pending-medic"),
    undefined,
  );
  assert.equal(directory.find(({ id }) => id === "outreach")?.medicMark, 0);
  // Application presentation shows selected teams before approval, even while
  // the avatar category is new-volunteer; it does not change roster eligibility.
  assert.deepEqual(
    (await listApplications(env.DB, organizer, "pending-")).rows.map(
      ({ id, category, medicMark }) => ({ id, category, medicMark }),
    ),
    [
      { id: "pending-medic", category: "new-volunteer", medicMark: 1 },
      { id: "pending-outreach", category: "new-volunteer", medicMark: 0 },
    ],
  );

  const selected = (await listEvents(env.DB, newMedic)).find(
    ({ id }) => id === "reserved",
  )!;
  assert.deepEqual(
    [
      selected.confirmed,
      selected.newVolunteerConfirmed,
      selected.medicConfirmed,
      selected.medicEligible,
    ],
    [2, 2, 0, 0],
  );
  assert.equal(
    (await listEvents(env.DB, outreach)).find(({ id }) => id === "reserved")
      ?.availableSpots,
    0,
  );
  await assert.rejects(
    changeSignup(env.DB, outreach, "reserved", "join"),
    statusError(409),
  );

  // A display-only team edit must refresh polling without changing capacity.
  await env.DB.prepare(
    "UPDATE profile SET teams='[\"outreach\"]' WHERE user_id='new-medic'",
  ).run();
  const unmarked = await listPublicRosters(env.DB, organizer, ["reserved"]);
  assert.notEqual(unmarked.version, before.version);
  assert.equal(
    unmarked.people.find(({ name }) => name === "new-medic V.")?.category,
    "new-volunteer",
  );
  assert.equal(
    unmarked.people.find(({ name }) => name === "new-medic V.")?.medicMark,
    0,
  );
  await env.DB.prepare(
    "UPDATE profile SET teams='[\"medic\"]' WHERE user_id='new-medic'",
  ).run();
  assert.equal(
    (await listPublicRosters(env.DB, organizer, ["reserved"])).version,
    before.version,
  );

  await env.DB.prepare(
    "UPDATE volunteer_status SET registration_approved=1 WHERE user_id='pending-medic'",
  ).run();
  assert.equal(
    (await listVolunteers(env.DB, organizer)).rows.find(
      ({ id }) => id === "pending-medic",
    )?.medicMark,
    1,
  );
  await changeSignup(env.DB, actors.get("eligible-medic")!, "reserved", "join");
  const after = (await listEvents(env.DB, newMedic)).find(
    ({ id }) => id === "reserved",
  )!;
  assert.deepEqual(
    [
      after.confirmed,
      after.newVolunteerConfirmed,
      after.medicConfirmed,
      after.medicEligible,
    ],
    [3, 2, 1, 0],
  );
  assert.equal(
    (await listPublicRosters(env.DB, organizer, ["reserved"])).people.filter(
      ({ medicMark }) => medicMark,
    ).length,
    2,
  );
  await assert.rejects(
    changeSignup(env.DB, outreach, "reserved", "join"),
    statusError(409),
  );
});

const draftInput = (actor: Actor, revision: string | null = null) => ({
  version: 1,
  userId: actor.id,
  revision,
  answers: { firstName: "  Draft name ", birthDate: "2020-01-01" },
});
const statusError = (status: number) => (error: unknown) =>
  error instanceof RequestError && error.status === status;

test("volunteer directory defaults to displayed roles and sorts the entire directory", async () => {
  const actor: Actor = {
    ...(await draftActor("organizer")),
    role: "organizer",
    applicationSubmitted: true,
    active: true,
    applicationApproved: true,
  };
  for (const [id, name, role, patrol, teams] of [
    ["organizer", "bravo", "organizer", 0, "[]"],
    ["medic", "zebra", "volunteer", 1, '["medic"]'],
    ["new", "Zulu", "volunteer", 0, "[]"],
    ["outreach", "Alpha", "volunteer", 1, "[]"],
    ["tie", "alpha", "volunteer", 0, "[]"],
  ] as const) {
    if (id !== actor.id) await draftActor(id);
    await env.DB.batch([
      env.DB.prepare("UPDATE user SET role=? WHERE id=?").bind(role, id),
      env.DB.prepare(
        `INSERT INTO profile (
          user_id, preferred_name, phone, birth_date, emergency_contact_name,
          emergency_contact_phone, emergency_contact_relationship, heard_about_us,
          motivation, teams, medical_certification, training_experience, registered_at, updated_at
        ) VALUES (?, ?, '555', '2000-01-01', 'Contact', '555', 'Friend', 'Friend', 'Help', ?, 'None', 'None', 0, 0)`,
      ).bind(id, name, teams),
      env.DB.prepare(
        "INSERT INTO volunteer_status (user_id, active, registration_approved, patrol_approved, approved_by, approved_at, updated_at) VALUES (?, 1, 1, ?, ?, ?, 0)",
      ).bind(id, patrol, patrol ? actor.id : null, patrol ? 0 : null),
    ]);
  }
  for (const [sort, direction, expected] of [
    ["name", "asc", ["outreach", "tie", "organizer", "medic", "new"]],
    ["name", "desc", ["new", "medic", "organizer", "outreach", "tie"]],
    // Default role order: new volunteer, outreach volunteer, medic, organizer.
    ["role", "asc", ["tie", "new", "outreach", "medic", "organizer"]],
    ["role", "desc", ["organizer", "medic", "outreach", "tie", "new"]],
  ] as const) {
    const page = await listVolunteers(env.DB, actor, "", sort, direction);
    assert.deepEqual(
      page.rows.map(({ id }) => id),
      expected,
    );
    assert.equal(page.allApplicantsCount, 5);
  }
  assert.deepEqual(
    (await listVolunteers(env.DB, actor)).rows.map(({ id }) => id),
    ["tie", "new", "outreach", "medic", "organizer"],
  );
  // A custom role order and role filter apply to the whole directory.
  assert.deepEqual(
    (
      await listVolunteers(env.DB, actor, "", "role", "asc", {
        roleOrder: ["organizer", "medic", "new", "volunteer"],
      })
    ).rows.map(({ id }) => id),
    ["organizer", "medic", "tie", "new", "outreach"],
  );
  const medics = await listVolunteers(env.DB, actor, "", "role", "asc", {
    roles: ["medic"],
  });
  assert.deepEqual(
    medics.rows.map(({ id }) => id),
    ["medic"],
  );
  assert.equal(medics.roleCounts.organizer, 1);
  assert.deepEqual(
    (await listVolunteers(env.DB, actor, "AL")).rows.map(({ id }) => id),
    ["tie", "outreach"],
  );
});

test("review queue loads every submitted entry and counts search matches independently of filters and profile views", async () => {
  const actor: Actor = {
    ...(await draftActor("queue-organizer")),
    role: "organizer",
    applicationSubmitted: true,
    active: true,
    applicationApproved: true,
  };
  await env.DB.prepare("UPDATE user SET role='organizer' WHERE id=?")
    .bind(actor.id)
    .run();
  const ids = [
    actor.id,
    "approved",
    ...Array.from(
      { length: 53 },
      (_, index) => `pending-${String(index).padStart(2, "0")}`,
    ),
  ];
  for (const id of ids) {
    if (id !== actor.id) await draftActor(id);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO profile (
        user_id, preferred_name, phone, birth_date, emergency_contact_name,
        emergency_contact_phone, emergency_contact_relationship, heard_about_us,
        motivation, teams, medical_certification, training_experience, registered_at, naloxone_completed_at, updated_at
      ) VALUES (?, ?, '555', '2000-01-01', 'Contact', '555', 'Friend', 'Friend', 'Help', '[]', 'None', 'None', 0, 0, 0)`,
      ).bind(id, id),
      env.DB.prepare(
        "INSERT INTO volunteer_status (user_id, active, registration_approved, patrol_approved, approved_by, approved_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 0)",
      ).bind(
        id,
        id === "pending-00" ? 0 : 1,
        id.startsWith("pending-") ? 0 : 1,
        id === "pending-01" ? 1 : 0,
        id === "pending-01" ? actor.id : null,
        id === "pending-01" ? 0 : null,
      ),
    ]);
  }
  const draft = await draftActor("draft-only");
  await saveApplicationDraft(env.DB, draft, draftInput(draft));
  await draftActor("account-only");
  // Even an anomalous account-only status cannot count without submission.
  await env.DB.prepare(
    "INSERT INTO volunteer_status (user_id, updated_at) VALUES ('account-only', 0)",
  ).run();
  const count = 53;
  const first = await listApplications(env.DB, actor, "", "awaiting");
  assert.equal(first.awaitingApprovalCount, count);
  assert.equal(await countReadyApplications(env.DB, actor), count);
  assert.equal(first.rows.length, count);
  assert.equal(first.allRows.length, count + 2);
  assert.equal(first.rows[0].active, 0); // Inactive is not an approval state.
  assert.equal(first.rows[1].patrolApproved, 1); // Neither is patrol approval.
  assert.equal(new Set(first.rows.map((row) => row.id)).size, count);
  for (const [search, expected] of [
    ["pending-02", 1],
    ["no match", 0],
    ["approved", 0],
  ] as const)
    assert.equal(
      (await listApplications(env.DB, actor, search, "awaiting"))
        .awaitingApprovalCount,
      expected,
    );
  assert.deepEqual(
    (await listApplications(env.DB, actor, "approved", "awaiting")).rows,
    [],
  );
  assert.equal(
    (await listVolunteers(env.DB, actor, "approved")).rows[0].id,
    "approved",
  );
  assert.deepEqual(
    (await listVolunteers(env.DB, actor)).rows.map(({ id }) => id).sort(),
    ["approved", actor.id],
  );
  assert.equal(
    (await listApplications(env.DB, actor)).allApplicantsCount,
    count + 2,
  );
  assert.equal(
    await env.DB.prepare("SELECT count(*) FROM audit_log").first("count(*)"),
    0,
  );
  // Sort the full result, keeping newest completions first
  // within status groups and case-insensitive name/id ties in either direction.
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE profile SET naloxone_completed_at=NULL WHERE user_id='pending-52'",
    ),
    env.DB.prepare(
      "UPDATE volunteer_status SET application_rejection_reason='Review decision' WHERE user_id='pending-01'",
    ),
    env.DB.prepare(
      "UPDATE profile SET preferred_name='ALPHA' WHERE user_id='pending-02'",
    ),
    env.DB.prepare(
      "UPDATE profile SET preferred_name='alpha' WHERE user_id='pending-03'",
    ),
    env.DB.prepare(
      "UPDATE profile SET teams='[\"medic\"]' WHERE user_id IN ('pending-01', 'pending-52')",
    ),
    env.DB.prepare(
      "UPDATE profile SET registered_at=2000, naloxone_completed_at=3000 WHERE user_id='pending-50'",
    ),
    env.DB.prepare(
      "UPDATE profile SET registered_at=4000, naloxone_completed_at=1000 WHERE user_id='pending-51'",
    ),
    env.DB.prepare(
      "UPDATE profile SET naloxone_completed_at=5000 WHERE user_id='pending-01'",
    ),
  ]);
  const pending = ids.filter((id) => id.startsWith("pending-"));
  const ties = ["pending-02", "pending-03"];
  const otherNames = pending.filter((id) => !ties.includes(id));
  const reviewNames = [
    ...ties,
    ...otherNames.filter((id) => !["pending-01", "pending-52"].includes(id)),
  ];
  const earlyCompletions = reviewNames.filter(
    (id) => !["pending-50", "pending-51"].includes(id),
  );
  const reviewByCompletion = ["pending-51", "pending-50", ...earlyCompletions];
  const approved = ["approved", actor.id];
  const reviewAndApprovedNames = [
    ...ties,
    "approved",
    ...reviewNames.slice(ties.length),
    actor.id,
  ];
  const earlyCompletionsAndApproved = [
    ...ties,
    "approved",
    ...earlyCompletions.slice(ties.length),
    actor.id,
  ];
  const defaultRows = (await listApplications(env.DB, actor)).rows;
  assert.equal(await countReadyApplications(env.DB, actor), count - 2);
  // Every visible status has a mutually exclusive filter. Counts include all
  // search matches, independently of the selected status.
  const expectedCounts = {
    awaitingApprovalCount: count - 2,
    inProgressCount: 1,
    rejectedCount: 1,
    approvedCount: 2,
  };
  for (const status of [
    "awaiting",
    "in-progress",
    "rejected",
    "approved",
  ] as const) {
    const expected = defaultRows.filter(
      (row) => applicationStatus(row) === status,
    );
    const directory = await listApplications(env.DB, actor, "", status);
    assert.deepEqual(directory.rows, expected);
    for (const [key, value] of Object.entries(expectedCounts))
      assert.equal(directory[key as keyof typeof expectedCounts], value);
    const searched = await listApplications(env.DB, actor, "pending-", status);
    assert.equal(searched.allApplicantsCount, count - 2); // ALPHA names do not match.
    assert.equal(searched.approvedCount, 0);
    assert.deepEqual(
      searched.rows,
      expected.filter((row) => row.name.startsWith("pending-")),
    );
    await assert.rejects(
      listApplications(env.DB, { ...actor, role: "volunteer" }, "", status),
      statusError(403),
    );
  }
  assert.deepEqual(
    defaultRows.map(({ id }) => id),
    [...reviewByCompletion, "pending-52", "pending-01", "approved", actor.id],
  );
  assert.deepEqual(
    defaultRows.slice(-2).map(({ applicationApproved }) => applicationApproved),
    [1, 1],
  );
  assert.equal(
    (await listApplications(env.DB, actor, "approved")).rows[0].id,
    "approved",
  );
  for (const [id, completedAt] of [
    ["pending-00", 0],
    ["pending-50", 3000],
    ["pending-51", 4000],
    ["pending-52", null],
    ["pending-01", 5000],
  ] as const)
    assert.equal(
      defaultRows.find((row) => row.id === id)?.applicationCompletedAt,
      completedAt,
    );
  for (const [sort, direction, expected] of [
    ["name", "asc", [...ties, "approved", ...otherNames, actor.id]],
    [
      "name",
      "desc",
      [actor.id, ...otherNames.toReversed(), "approved", ...ties],
    ],
    [
      "progress",
      "asc",
      [...reviewByCompletion, "pending-52", "pending-01", ...approved],
    ],
    [
      "progress",
      "desc",
      [...approved, "pending-01", "pending-52", ...reviewByCompletion],
    ],
    // Medic interest follows outreach in the default role order.
    ["role", "asc", [...reviewAndApprovedNames, "pending-01", "pending-52"]],
    ["role", "desc", ["pending-01", "pending-52", ...reviewAndApprovedNames]],
    [
      "completed",
      "asc",
      [
        "pending-52",
        ...earlyCompletionsAndApproved,
        "pending-50",
        "pending-51",
        "pending-01",
      ],
    ],
    [
      "completed",
      "desc",
      [
        "pending-01",
        "pending-51",
        "pending-50",
        ...earlyCompletionsAndApproved,
        "pending-52",
      ],
    ],
  ] as const) {
    const directory = await listApplications(
      env.DB,
      actor,
      "",
      "all",
      sort,
      direction,
    );
    assert.deepEqual(
      directory.rows.map(({ id }) => id),
      expected,
    );
    assert.equal(directory.allApplicantsCount, count + 2);
    assert.equal(directory.awaitingApprovalCount, count - 2);
  }
  assert.deepEqual(
    (
      await listApplications(
        env.DB,
        actor,
        "ALPHA",
        "awaiting",
        "progress",
        "desc",
      )
    ).rows.map(({ id }) => id),
    ties,
  );
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE profile SET registered_at=0, naloxone_completed_at=0, teams='[]' WHERE user_id IN ('pending-01', 'pending-50', 'pending-51', 'pending-52')",
    ),
    env.DB.prepare(
      "UPDATE volunteer_status SET application_rejection_reason=NULL WHERE user_id='pending-01'",
    ),
    env.DB.prepare(
      "UPDATE profile SET preferred_name=user_id WHERE user_id IN ('pending-02', 'pending-03')",
    ),
  ]);
  const profile = await viewVolunteerProfile(env.DB, actor, "pending-02");
  assert.equal(profile?.email, "pending-02@example.org");
  assert.equal(profile?.answers.preferredName, "pending-02");
  assert.equal(profile?.submittedAt, "1970-01-01T00:00:00.000Z");
  // Legacy profiles have no recorded acknowledgement; never invent one.
  assert.equal(profile?.codeOfConductVersion, null);
  assert.equal(profile?.codeOfConductAcceptedAt, null);
  assert.equal(profile?.submission, null);
  assert.equal(
    (await listApplications(env.DB, actor, "pending-02", "awaiting")).rows
      .length,
    1,
  );
  assert.equal(
    (await listApplications(env.DB, actor)).awaitingApprovalCount,
    count,
  );
  // A submitted form is still in progress until the earlier course step is complete.
  await env.DB.prepare(
    "UPDATE profile SET naloxone_completed_at=NULL WHERE user_id='pending-02'",
  ).run();
  const inProgress = await listApplications(env.DB, actor, "pending-02");
  assert.deepEqual(
    (await listVolunteers(env.DB, actor, "pending-02")).rows,
    [],
  );
  assert.equal(inProgress.rows[0].applicationReadyForReview, 0);
  assert.equal(inProgress.allApplicantsCount, 1);
  assert.equal(inProgress.awaitingApprovalCount, 0);
  await assert.rejects(
    rejectApplication(env.DB, actor, {
      userId: inProgress.rows[0].id,
      version: inProgress.rows[0].updatedAt,
      reason: "Cannot review an unfinished application.",
    }),
    statusError(409),
  );
  assert.deepEqual(
    (await listApplications(env.DB, actor, "pending-02", "awaiting")).rows,
    [],
  );
  assert.equal(
    (await listApplications(env.DB, actor)).awaitingApprovalCount,
    count - 1,
  );
  await env.DB.prepare(
    "UPDATE profile SET naloxone_completed_at=0 WHERE user_id='pending-02'",
  ).run();
  const ready = await listApplications(env.DB, actor, "pending-02", "awaiting");
  assert.equal(ready.rows[0].applicationReadyForReview, 1);
  assert.equal(ready.awaitingApprovalCount, 1);
  assert.equal(
    await env.DB.prepare("SELECT action FROM audit_log").first("action"),
    "profile_viewed",
  );
  // This queue test models legacy submissions without newly required milestones.
  await env.DB.prepare(
    "DELETE FROM discord_requirement WHERE user_id='pending-02'",
  ).run();
  const approval = await setVolunteerStatus(
    env.DB,
    actor,
    {
      userId: "pending-02",
      version: 0,
      active: true,
      applicationApproved: true,
      patrolApproved: false,
      notify: true,
    },
    true,
  );
  await deliverNotifications(
    {
      ...env,
      APP_ENV: "local",
      AUTH_BASE_URL: "https://afterhoursoutreach.ca",
    },
    approval.operation,
  );
  const payload = await env.DB.prepare(
    "SELECT payload FROM event_notification_batch WHERE operation_id=?",
  )
    .bind(approval.operation)
    .first<string>("payload");
  const approvalEmails = JSON.parse(payload!) as {
    to: string[];
    subject: string;
    text: string;
  }[];
  // The volunteer's email and the organization inbox's notice share one batch.
  assert.equal(approvalEmails.length, 2);
  const notice = approvalEmails.find(
    ({ to }) => to[0] === "info@afterhoursoutreach.ca",
  )!;
  const approvalEmail = approvalEmails.find(
    ({ to }) => to[0] === "pending-02@example.org",
  )!;
  const applicant = /^Applicant: (\S.*)\n/.exec(notice.text)?.[1];
  assert.ok(applicant);
  assert.equal(
    notice.subject,
    `Volunteer application from ${applicant} approved`,
  );
  assert.equal(
    notice.text,
    `Applicant: ${applicant}\nApproved by: ${actor.name}\n\nView profile: https://afterhoursoutreach.ca/volunteers/pending-02`,
  );
  assert.equal(approvalEmail.subject, "Your volunteer application is approved");
  assert.ok(
    approvalEmail.text.startsWith(
      `${actor.name} approved your volunteer application. Thank you for volunteering!`,
    ),
  );
  assert.match(
    approvalEmail.text,
    /You can register for any upcoming patrol with open new volunteer spots\./,
  );
  assert.doesNotMatch(approvalEmail.text, /Includes orientation|Naloxone/);
  assert.match(
    approvalEmail.text,
    /Events: https:\/\/afterhoursoutreach\.ca\/events$/,
  );
  for (const [active, patrolApproved, subject, guidance] of [
    [
      false,
      false,
      "Your volunteer account is inactive",
      /Contact a director at info@afterhoursoutreach\.ca to restore access/,
    ],
    [
      true,
      true,
      "Your volunteer account is active again",
      /^You can register for any upcoming patrol with open spots\.$/,
    ],
  ] as const) {
    if (patrolApproved)
      await setOgVolunteer(env.DB, actor, {
        userId: "pending-02",
        version: (await listVolunteers(env.DB, actor, "pending-02")).rows[0]
          .updatedAt,
        og: true,
      });
    const current = (await listVolunteers(env.DB, actor, "pending-02")).rows[0];
    const accessChange = await setVolunteerStatus(env.DB, actor, {
      userId: current.id,
      version: current.updatedAt,
      active,
      notify: true,
    });
    const email = await env.DB.prepare(
      "SELECT subject, body, delivery_to AS recipient FROM event_notification WHERE operation_id=?",
    )
      .bind(accessChange.operation)
      .first<{ subject: string; body: string; recipient: string }>();
    assert.equal(email?.subject, subject);
    assert.equal(email?.recipient, "pending-02@example.org");
    assert.match(email!.body, guidance);
    assert.doesNotMatch(
      email!.body,
      /Includes orientation|Sign in to view your events/,
    );
    // Legacy profiles need no new course confirmation.
    if (patrolApproved)
      assert.doesNotMatch(email!.body, /Naloxone|Volunteer page/);
  }
  const after = await listApplications(env.DB, actor, "pending-02", "awaiting");
  assert.deepEqual(after.rows, []);
  assert.equal(after.allApplicantsCount, 1);
  assert.equal(after.awaitingApprovalCount, 0);
  assert.equal(
    (await listApplications(env.DB, actor, "pending-02")).rows[0]
      .applicationApproved,
    1,
  );
  assert.equal(
    (await listVolunteers(env.DB, actor, "pending-02")).rows[0]
      .applicationApproved,
    1,
  );
  const version = (await listVolunteers(env.DB, actor, "pending-02")).rows[0]
    .updatedAt;
  const revocation = await setVolunteerStatus(
    env.DB,
    actor,
    {
      userId: "pending-02",
      version,
      active: true,
      applicationApproved: false,
      patrolApproved: false,
      notify: true,
      reason: "Approved by mistake.",
    },
    true,
  );
  // Only approvals reach the organization inbox.
  assert.equal(revocation.staffNotified, false);
  assert.equal(
    await env.DB.prepare(
      "SELECT count(*) AS count FROM event_notification WHERE operation_id=?",
    )
      .bind(revocation.operation)
      .first("count"),
    1,
  );
  const revokedEmail = await env.DB.prepare(
    "SELECT subject, body FROM event_notification WHERE operation_id=?",
  )
    .bind(revocation.operation)
    .first<{ subject: string; body: string }>();
  assert.equal(
    revokedEmail?.subject,
    "Your volunteer application approval was revoked",
  );
  assert.match(revokedEmail!.body, /awaiting director approval again/);
  assert.match(revokedEmail!.body, /Reason: Approved by mistake\./);
  assert.match(revokedEmail!.body, /Any upcoming registrations were cancelled/);
  assert.doesNotMatch(
    revokedEmail!.body,
    /check your events|register for an available spot/,
  );
  assert.equal(
    (await listApplications(env.DB, actor, "pending-02", "awaiting"))
      .awaitingApprovalCount,
    1,
  );
  assert.deepEqual(
    (await listVolunteers(env.DB, actor, "pending-02")).rows,
    [],
  );
  // A reason only accompanies revoking an approved application.
  await assert.rejects(
    setVolunteerStatus(env.DB, actor, {
      userId: "pending-02",
      version: (await listApplications(env.DB, actor, "pending-02")).rows[0]
        .updatedAt,
      active: false,
      applicationApproved: false,
      patrolApproved: false,
      reason: "Not a revocation.",
    }),
    statusError(400),
  );
  for (const denied of [
    { ...actor, role: "volunteer" as const },
    { ...actor, active: false },
    { ...actor, applicationSubmitted: false },
    { ...actor, twoFactorEnabled: true, twoFactorVerified: false },
  ]) {
    await assert.rejects(
      listApplications(env.DB, denied, "", "awaiting"),
      statusError(403),
    );
    await assert.rejects(
      countReadyApplications(env.DB, denied),
      statusError(403),
    );
  }
  // Organizer event access is a role exception, not application approval.
  await env.DB.prepare(
    "UPDATE volunteer_status SET registration_approved=0 WHERE user_id=?",
  )
    .bind(actor.id)
    .run();
  const organizerQueue = await listApplications(
    env.DB,
    { ...actor, applicationApproved: false },
    "queue-organizer",
    "awaiting",
  );
  assert.equal(organizerQueue.awaitingApprovalCount, 1);
  assert.equal(organizerQueue.rows[0].id, actor.id);
  const rejection = {
    userId: "pending-02",
    version: (await listApplications(env.DB, actor, "pending-02")).rows[0]
      .updatedAt,
    reason: "We cannot accommodate your availability.",
  };
  const decision = await rejectApplication(env.DB, actor, rejection);
  assert.equal(
    (await loadApplicationProgress(env.DB, rejection.userId))
      .applicationRejectionReason,
    rejection.reason,
  );
  assert.equal(
    (await listApplications(env.DB, actor, rejection.userId, "awaiting"))
      .awaitingApprovalCount,
    0,
  );
  const localSender = emailSender();
  const localDelivery = await deliverNotifications(
    { ...env, APP_ENV: "local" },
    decision.operation,
    localSender,
  );
  assert.equal(localDelivery.simulated, 1);
  assert.equal(localSender.send.mock.calls.length, 0);
  const rejectionPayload = JSON.parse(
    (await env.DB.prepare(
      "SELECT payload FROM event_notification_batch WHERE operation_id=?",
    )
      .bind(decision.operation)
      .first<string>("payload"))!,
  );
  assert.ok(rejectionPayload[0].text.includes(rejection.reason));
  assert.deepEqual(rejectionPayload[0].to, ["pending-02@example.org"]);
  const beforeDeletion = await countReadyApplications(env.DB, actor);
  await env.DB.prepare(
    "UPDATE user SET deleted_at=0 WHERE id='pending-00'",
  ).run();
  assert.equal(await countReadyApplications(env.DB, actor), beforeDeletion - 1);
  await env.DB.prepare("DELETE FROM session WHERE id=?")
    .bind(actor.sessionId)
    .run();
  await assert.rejects(
    viewVolunteerProfile(env.DB, actor, "pending-02"),
    statusError(403),
  ); // A stale organizer actor cannot disclose email or application answers.
  await assert.rejects(
    rejectApplication(env.DB, actor, {
      ...rejection,
      userId: "pending-03",
      version: 0,
    }),
    statusError(409),
  );
  assert.equal(
    await env.DB.prepare(
      "SELECT application_rejection_reason FROM volunteer_status WHERE user_id='pending-03'",
    ).first("application_rejection_reason"),
    null,
  );
});

const completeAnswers = () =>
  draftProfileValues(
    applicationDraftAnswersSchema.parse({
      firstName: "Volunteer",
      lastName: "Applicant",
      phone: "604-555-0100",
      birthDate: "1995-01-01",
      emergencyName: "Contact",
      emergencyPhone: "604-555-0101",
      emergencyRelationship: "Friend",
      heardAboutUsSources: ["internet"],
      motivation: "I want to help.",
      teams: ["outreach"],
      training: ["none"],
    }),
  );

test("drafts merge independent concurrent edits, reject same-field changes, and retry lost responses", async () => {
  const actor = await draftActor();
  const first = await saveApplicationDraft(env.DB, actor, draftInput(actor));
  const request = {
    ...draftInput(actor, first.revision),
    baseline: first.answers,
  };
  await Promise.all([
    saveApplicationDraft(env.DB, actor, {
      ...request,
      answers: { ...first.answers, phone: "local phone" },
    }),
    saveApplicationDraft(env.DB, actor, {
      ...request,
      answers: { ...first.answers, pronouns: "remote pronouns" },
    }),
  ]);
  const merged = (await loadApplicationDraft(env.DB, actor.id))!;
  assert.equal(merged.answers.phone, "local phone");
  assert.equal(merged.answers.pronouns, "remote pronouns");
  await saveApplicationDraft(env.DB, actor, {
    ...request,
    answers: { ...first.answers, phone: "local phone" },
  });
  assert.deepEqual(
    (await loadApplicationDraft(env.DB, actor.id))?.answers,
    merged.answers,
  );
  await assert.rejects(
    saveApplicationDraft(env.DB, actor, {
      ...request,
      answers: { ...first.answers, phone: "different phone" },
    }),
    statusError(409),
  );
});

test("profile edits merge independent fields, retain same-field input for explicit choice, and retry without duplicate audit", async () => {
  const actor = await draftActor();
  const baseline = completeAnswers();
  await saveProfile(env.DB, actor.id, {
    ...baseline,
    codeOfConductAccepted: true,
  });
  const [one, two] = await Promise.all([
    saveProfile(
      env.DB,
      actor.id,
      { ...baseline, phone: "604-555-0111" },
      { actor, baseline, intent: "edit" },
    ),
    saveProfile(
      env.DB,
      actor.id,
      { ...baseline, pronouns: "they/them" },
      { actor, baseline, intent: "edit" },
    ),
  ]);
  assert.equal(one.firstSubmitted, false);
  assert.equal(two.firstSubmitted, false);
  const latest = (await loadProfile(env.DB, actor.id))!;
  assert.equal(latest.phone, "604-555-0111");
  assert.equal(latest.pronouns, "they/them");
  const audits = () =>
    env.DB.prepare("SELECT count(*) FROM audit_log WHERE subject_id=?")
      .bind(actor.id)
      .first("count(*)");
  const count = await audits();
  await saveProfile(
    env.DB,
    actor.id,
    { ...baseline, phone: "604-555-0111" },
    { baseline, intent: "edit" },
  );
  assert.equal(await audits(), count);
  await assert.rejects(
    saveProfile(
      env.DB,
      actor.id,
      { ...baseline, phone: "604-555-0122" },
      { baseline, intent: "edit" },
    ),
    (error: unknown) => {
      assert.ok(error instanceof RequestError && error.status === 409);
      assert.deepEqual(error.details?.latest, latest);
      return true;
    },
  );
  await saveProfile(
    env.DB,
    actor.id,
    { ...latest, phone: "604-555-0122" },
    { baseline: latest, intent: "edit" },
  );
  assert.equal((await loadProfile(env.DB, actor.id))?.phone, "604-555-0122");
  await assert.rejects(
    saveProfile(env.DB, actor.id, baseline),
    statusError(428),
  );
  const beforeRetry = (await loadProfile(env.DB, actor.id))!;
  const padded = { ...beforeRetry, preferredName: "  Trimmed retry  " };
  await saveProfile(env.DB, actor.id, padded, {
    baseline: beforeRetry,
    intent: "edit",
  });
  const retryAudits = await audits();
  await saveProfile(env.DB, actor.id, padded, {
    baseline: beforeRetry,
    intent: "edit",
  });
  assert.equal(await audits(), retryAudits);
  assert.equal(
    (await loadProfile(env.DB, actor.id))?.preferredName,
    "Trimmed retry",
  );
});

test("concurrent first submissions are insert-only and durable first-submission intents run once", async () => {
  const actor = await draftActor();
  const answers = completeAnswers();
  // A stand-in intent in an existing table tests the transaction contract without
  // implementing notification delivery or requiring a schema change.
  const options = {
    actor,
    intent: "submit" as const,
    firstSubmissionStatements: ({
      operationId,
      writeGuard,
    }: {
      operationId: string;
      writeGuard: string;
    }) => [
      env.DB.prepare(
        `INSERT INTO audit_log (id,actor_id,subject_id,action,changed_fields,created_at) SELECT ?,?,?,'submission_intent','[]',0 WHERE ${writeGuard}`,
      ).bind(crypto.randomUUID(), actor.id, actor.id, operationId),
    ],
  };
  const results = await Promise.all([
    saveProfile(
      env.DB,
      actor.id,
      { ...answers, codeOfConductAccepted: true },
      options,
    ),
    saveProfile(
      env.DB,
      actor.id,
      { ...answers, phone: "604-555-0199", codeOfConductAccepted: true },
      options,
    ),
  ]);
  assert.equal(results.filter((result) => result.firstSubmitted).length, 1);
  const winner = results.find((result) => result.firstSubmitted)!;
  assert.deepEqual(await loadProfile(env.DB, actor.id), winner.answers);
  const snapshot = await loadSubmittedApplication(env.DB, actor.id);
  assert.deepEqual(snapshot?.answers, winner.answers);
  const retry = await saveProfile(
    env.DB,
    actor.id,
    {
      ...answers,
      preferredName: "Must not overwrite",
      codeOfConductAccepted: true,
    },
    options,
  );
  assert.equal(retry.alreadySubmitted, true);
  assert.deepEqual(await loadProfile(env.DB, actor.id), winner.answers);
  assert.equal(
    await env.DB.prepare("SELECT count(*) FROM audit_log").first("count(*)"),
    2,
  );
});

test("simultaneous profile name edits allow one winner and preserve the original submission", async () => {
  const actor = await draftActor();
  const baseline = completeAnswers();
  await saveProfile(env.DB, actor.id, {
    ...baseline,
    codeOfConductAccepted: true,
  });
  const original = await loadSubmittedApplication(env.DB, actor.id);
  const results = await Promise.allSettled(
    [{ firstName: "One" }, { lastName: "Two" }].map((name) =>
      saveProfile(
        env.DB,
        actor.id,
        { ...baseline, ...name },
        { actor, baseline, intent: "edit" },
      ),
    ),
  );
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    1,
  );
  const rejected = results.find((result) => result.status === "rejected");
  assert.ok(
    rejected?.status === "rejected" && statusError(409)(rejected.reason),
  );
  assert.deepEqual(rejected.reason.details.conflicts, [
    ["firstName", "middleNames", "lastName"],
  ]);
  assert.deepEqual(await loadSubmittedApplication(env.DB, actor.id), original);
  assert.equal(
    await env.DB.prepare("SELECT count(*) FROM audit_log").first("count(*)"),
    2,
  );
});

test("submission checks draft revisions/generations, races autosave safely, and revoked sessions cannot submit", async () => {
  const actor = await draftActor();
  const answers = completeAnswers();
  const {
    heardAboutUs: _referral,
    certification: _certification,
    ...draftAnswers
  } = answers;
  const draft = await saveApplicationDraft(env.DB, actor, {
    ...draftInput(actor),
    answers: draftAnswers,
  });
  const input = { ...answers, codeOfConductAccepted: true };
  const options = {
    actor,
    intent: "submit" as const,
    draft: { revision: draft.revision, generation: null },
  };
  const race = await Promise.allSettled([
    saveProfile(env.DB, actor.id, input, options),
    saveApplicationDraft(env.DB, actor, {
      ...draftInput(actor, draft.revision),
      baseline: draft.answers,
      answers: { ...draft.answers, pronouns: "late edit" },
    }),
  ]);
  if (race[0].status === "fulfilled") {
    assert.equal(await loadApplicationDraft(env.DB, actor.id), null);
    assert.equal(await hasApplied(env.DB, actor.id), true);
  } else {
    assert.ok(statusError(409)(race[0].reason));
    assert.equal(await hasApplied(env.DB, actor.id), false);
    assert.equal(
      (await loadApplicationDraft(env.DB, actor.id))?.answers.pronouns,
      "late edit",
    );
  }
  const discarded = await draftActor("discarded");
  const old = await saveApplicationDraft(
    env.DB,
    discarded,
    draftInput(discarded),
  );
  const discardId = crypto.randomUUID();
  await discardApplicationDraft(env.DB, discarded, {
    userId: discarded.id,
    generation: null,
    discardId,
  });
  await assert.rejects(
    saveApplicationDraft(env.DB, discarded, {
      ...draftInput(discarded, old.revision),
      baseline: old.answers,
    }),
    statusError(409),
  );
  await assert.rejects(
    saveProfile(env.DB, discarded.id, input, {
      actor: discarded,
      intent: "submit",
      draft: { revision: old.revision, generation: null },
    }),
    statusError(409),
  );
  assert.deepEqual(await loadApplicationDraftState(env.DB, discarded.id), {
    draft: null,
    generation: discardId,
  });
  await env.DB.prepare("DELETE FROM session WHERE id=?")
    .bind(discarded.sessionId)
    .run();
  await assert.rejects(
    saveProfile(env.DB, discarded.id, input, {
      actor: discarded,
      intent: "submit",
      draft: { revision: null, generation: discardId },
    }),
    statusError(401),
  );
  assert.equal(await hasApplied(env.DB, discarded.id), false);
});

test("durable first-submission intent failures roll back answers and side effects", async () => {
  const actor = await draftActor();
  await assert.rejects(
    saveProfile(
      env.DB,
      actor.id,
      { ...completeAnswers(), codeOfConductAccepted: true },
      {
        actor,
        intent: "submit",
        firstSubmissionStatements: () => [
          env.DB.prepare("INSERT INTO table_that_does_not_exist VALUES (1)"),
        ],
      },
    ),
  );
  assert.equal(await hasApplied(env.DB, actor.id), false);
  assert.equal(
    await env.DB.prepare("SELECT count(*) FROM audit_log").first("count(*)"),
    0,
  );
});

test("application progress and organizer attribution use application audits, not patrol approval or unrelated updates", async () => {
  const actor = await draftActor();
  assert.deepEqual(await loadApplicationProgress(env.DB, actor.id), {
    submittedAt: null,
    naloxoneCompletedAt: null,
    applicationApproved: false,
    applicationApprovedAt: null,
    applicationRejectionReason: null,
    discordRequired: true,
    discordCompletedAt: null,
  });
  await saveProfile(env.DB, actor.id, {
    ...completeAnswers(),
    codeOfConductAccepted: true,
  });
  const submission = await loadSubmittedApplication(env.DB, actor.id);
  assert.ok(submission);
  const confirmedAt = Date.now();
  // Model a grandfathered profile; new Discord milestones are covered separately.
  await env.DB.prepare("DELETE FROM discord_requirement WHERE user_id=?")
    .bind(actor.id)
    .run();
  await env.DB.batch([
    env.DB.prepare("UPDATE user SET role='organizer' WHERE id=?").bind(
      actor.id,
    ),
    env.DB.prepare(
      "UPDATE profile SET naloxone_completed_at=? WHERE user_id=?",
    ).bind(confirmedAt, actor.id),
    env.DB.prepare(
      `UPDATE volunteer_status SET registration_approved=1, patrol_approved=1,
        approved_by=?, approved_at=1234, updated_at=5678 WHERE user_id=?`,
    ).bind(actor.id, actor.id),
  ]);
  const undated = await loadApplicationProgress(env.DB, actor.id);
  assert.equal(undated.submittedAt, Date.parse(submission.submittedAt));
  assert.equal(undated.naloxoneCompletedAt, confirmedAt);
  assert.equal(undated.applicationApproved, true);
  assert.equal(undated.applicationApprovedAt, null);
  const reviewer: Actor = {
    ...actor,
    role: "organizer",
    applicationSubmitted: true,
    active: true,
  };
  assert.equal(
    (await viewVolunteerProfile(env.DB, reviewer, actor.id))
      ?.applicationApprovedBy,
    null,
  ); // Never infer a legacy application approver from patrol approved_by.
  assert.equal(isApplicationComplete(undated), true);
  assert.equal(
    isApplicationComplete({ ...undated, applicationApproved: false }),
    false,
  );
  const approver = await draftActor("application-approver");
  await saveProfile(env.DB, approver.id, {
    ...completeAnswers(),
    firstName: "Alexandra",
    middleNames: "Marie",
    lastName: "Montgomery",
    preferredName: "Alex",
    codeOfConductAccepted: true,
  });
  await env.DB.prepare(
    "UPDATE user SET role='organizer',name='Application Organizer' WHERE id=?",
  )
    .bind(approver.id)
    .run();
  await env.DB.prepare(
    `INSERT INTO audit_log (id, actor_id, subject_id, action, changed_fields, created_at)
      VALUES ('application-approval', ?, ?, 'approval_changed', '["registrationApproved"]', 2000),
        ('patrol-approval', ?, ?, 'approval_changed', '["patrolApproved"]', 3000)`,
  )
    .bind(approver.id, actor.id, actor.id, actor.id)
    .run();
  const dated = await loadApplicationProgress(env.DB, actor.id);
  assert.equal(dated.applicationApprovedAt, 2000);
  assert.deepEqual(
    (await viewVolunteerProfile(env.DB, reviewer, actor.id))
      ?.applicationApprovedBy,
    {
      id: approver.id,
      profileId: approver.id,
      name: "Alex M.",
      approvedAt: 2000,
    },
  ); // A later, different patrol approver must not replace the application approver.
  assert.equal("applicationApprovedBy" in dated, false);
  assert.equal(
    "applicationApprovedBy" in (await loadProfile(env.DB, actor.id))!,
    false,
  );
  await assert.rejects(
    viewVolunteerProfile(
      env.DB,
      {
        ...reviewer,
        role: "volunteer",
        applicationApproved: true,
        applicationComplete: true,
      },
      actor.id,
    ),
    statusError(403),
  );
  assert.equal(isApplicationComplete(dated), true);
  assert.equal(isApplicationComplete({ ...dated, submittedAt: null }), false);
  assert.equal(
    isApplicationComplete({ ...dated, naloxoneCompletedAt: null }),
    false,
  );
  await env.DB.prepare("DELETE FROM profile WHERE user_id=?")
    .bind(approver.id)
    .run();
  assert.deepEqual(
    (await viewVolunteerProfile(env.DB, reviewer, actor.id))
      ?.applicationApprovedBy,
    {
      id: approver.id,
      profileId: null,
      name: "Application O.",
      approvedAt: 2000,
    },
  ); // Missing profiles retain name-only attribution without a broken link.
  await saveProfile(env.DB, approver.id, {
    ...completeAnswers(),
    codeOfConductAccepted: true,
  });
  await env.DB.prepare("UPDATE user SET deleted_at=? WHERE id=?")
    .bind(Date.now(), approver.id)
    .run();
  assert.equal(
    (await viewVolunteerProfile(env.DB, reviewer, actor.id))
      ?.applicationApprovedBy?.profileId,
    null,
  ); // Retained decision records do not link to a deleted account's profile.
  await env.DB.prepare(
    "UPDATE volunteer_status SET registration_approved=0 WHERE user_id=?",
  )
    .bind(actor.id)
    .run();
  const revoked = await loadApplicationProgress(env.DB, actor.id);
  assert.equal(revoked.applicationApproved, false);
  assert.equal(revoked.applicationApprovedAt, null);
  assert.equal(
    (await viewVolunteerProfile(env.DB, reviewer, actor.id))
      ?.applicationApprovedBy,
    null,
  );
  assert.equal(isApplicationComplete(revoked), false);
  assert.equal(
    isApplicationComplete({ ...revoked, applicationApproved: true }),
    true,
  );
  await setVolunteerStatus(env.DB, reviewer, {
    userId: actor.id,
    version: 5678,
    active: true,
    applicationApproved: true,
    patrolApproved: true,
  });
  const reapproved = (await viewVolunteerProfile(env.DB, reviewer, actor.id))
    ?.applicationApprovedBy;
  assert.equal(reapproved?.id, reviewer.id);
  assert.equal(
    reapproved?.approvedAt,
    (await loadApplicationProgress(env.DB, actor.id)).applicationApprovedAt,
  ); // Reapproval uses the latest applicationApproved audit, not the old approver.
});

async function newVolunteerFixture() {
  const organizer = {
    ...(await draftActor("patrol-organizer")),
    role: "organizer" as const,
    applicationSubmitted: true,
    active: true,
  };
  const volunteer = await draftActor("patrol-new-volunteer");
  for (const actor of [organizer, volunteer])
    await saveProfile(env.DB, actor.id, {
      ...completeAnswers(),
      codeOfConductAccepted: true,
    });
  await env.DB.batch([
    env.DB.prepare("UPDATE user SET role='organizer' WHERE id=?").bind(
      organizer.id,
    ),
    env.DB.prepare(
      `UPDATE volunteer_status SET registration_approved=1, active=1, updated_at=0`,
    ),
    // Only the volunteer is new here.
    env.DB.prepare(
      "UPDATE volunteer_status SET patrol_approved=1, approved_by=user_id, approved_at=0 WHERE user_id=?",
    ).bind(organizer.id),
  ]);
  const day = 86_400_000;
  const tomorrow = Date.now() + day;
  const book = async (id: string, startsAt: number) => {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO event (id,type,starts_at,meeting_point,spots,created_by,created_at,updated_at)
        VALUES (?,'patrol',?,'Meeting point',8,?,0,0)`,
      ).bind(id, tomorrow, organizer.id),
      env.DB.prepare(
        "INSERT INTO signup (id,event_id,user_id,created_at,updated_at) VALUES (?,?,?,0,0)",
      ).bind(`${id}-signup`, id, volunteer.id),
      env.DB.prepare("UPDATE event SET starts_at=? WHERE id=?").bind(
        startsAt,
        id,
      ),
    ]);
    return patrolEnd({ startsAt });
  };
  const status = async () =>
    (await env.DB.prepare(
      "SELECT patrol_approved AS og, approved_by AS approvedBy, updated_at AS version FROM volunteer_status WHERE user_id=?",
    )
      .bind(volunteer.id)
      .first<{ og: number; approvedBy: string | null; version: number }>())!;
  const categories = async (...ids: string[]) =>
    Object.fromEntries(
      (await listRosters(env.DB, organizer, ids)).map((row) => [
        row.eventId,
        row.category,
      ]),
    );
  const count = (table: "event_notification" | "audit_log") =>
    env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<number>("n");
  await env.DB.prepare("DELETE FROM audit_log").run();
  return { organizer, volunteer, day, book, status, categories, count };
}

test("a volunteer stops being new when their first patrol ends, which its roster keeps showing", async () => {
  const { volunteer, day, book, status, categories, count } =
    await newVolunteerFixture();
  await env.DB.prepare("UPDATE profile SET teams='[\"medic\"]' WHERE user_id=?")
    .bind(volunteer.id)
    .run();
  const start = Date.now() - 3 * day;
  const end = await book("first", start);
  await book("second", start + day);
  await book("upcoming", Date.now() + day);
  const ids = ["first", "second", "upcoming"];
  for (const now of [start - 1, start + 1, end - 1])
    assert.equal(await finishFirstPatrols(env.DB, now), 0);
  assert.equal((await status()).og, 0);
  // A new medic counts only as a new volunteer until then.
  assert.deepEqual(Object.values(await categories(...ids)), [
    "new-volunteer",
    "new-volunteer",
    "new-volunteer",
  ]);
  assert.equal(await finishFirstPatrols(env.DB, end), 1);
  const saved = await status();
  assert.deepEqual([saved.og, saved.approvedBy], [1, volunteer.id]);
  assert.deepEqual(await categories(...ids), {
    first: "new-volunteer",
    second: "medic",
    upcoming: "medic",
  });
  // Later runs change nothing, and nobody is emailed.
  assert.equal(await finishFirstPatrols(env.DB, Date.now()), 0);
  assert.deepEqual(await status(), saved);
  assert.equal(await count("event_notification"), 0);
  assert.equal(await count("audit_log"), 0);
});

test("cancelled patrols, cancelled registrations and unapproved applications don't end the new volunteer status", async () => {
  const { volunteer, day, book, status } = await newVolunteerFixture();
  await book("cancelled-patrol", Date.now() - 4 * day);
  await book("cancelled-signup", Date.now() - 3 * day);
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE event SET cancelled_at=1 WHERE id='cancelled-patrol'",
    ),
    env.DB.prepare(
      "UPDATE signup SET status='cancelled' WHERE id='cancelled-signup-signup'",
    ),
  ]);
  assert.equal(await finishFirstPatrols(env.DB), 0);
  await book("attended", Date.now() - 2 * day);
  const setApplication = (approved: number) =>
    env.DB.prepare(
      "UPDATE volunteer_status SET registration_approved=? WHERE user_id=?",
    )
      .bind(approved, volunteer.id)
      .run();
  await setApplication(0);
  assert.equal(await finishFirstPatrols(env.DB), 0);
  assert.equal((await status()).og, 0);
  await setApplication(1);
  assert.equal(await finishFirstPatrols(env.DB), 1);
});

test("removing someone from their first patrol makes them new again until another one ends", async () => {
  const { day, book, status, categories } = await newVolunteerFixture();
  await book("missed", Date.now() - 3 * day);
  await finishFirstPatrols(env.DB);
  assert.equal((await status()).og, 1);
  await env.DB.prepare(
    "UPDATE signup SET status='cancelled' WHERE id='missed-signup'",
  ).run();
  assert.deepEqual(
    [(await status()).og, (await status()).approvedBy],
    [0, null],
  );
  assert.equal(await finishFirstPatrols(env.DB), 0);
  await book("attended", Date.now() - 2 * day);
  assert.equal(await finishFirstPatrols(env.DB), 1);
  assert.deepEqual(await categories("attended"), {
    attended: "new-volunteer",
  });
});

test("a director can mark an existing volunteer as OG, and undo it only until their first patrol ends", async () => {
  const { organizer, volunteer, day, book, status, categories, count } =
    await newVolunteerFixture();
  const firstEnd = await book("first", Date.now() + day);
  await book("second", Date.now() + 2 * day);
  const choose = async (og: boolean, version?: number) =>
    setOgVolunteer(env.DB, organizer, {
      userId: volunteer.id,
      version: version ?? (await status()).version,
      og,
    });
  // Only a first patrol's roster offers it.
  const actions = async () =>
    Object.fromEntries(
      (await listRosters(env.DB, organizer, ["first", "second"])).map((row) => [
        row.eventId,
        row.ogAction,
      ]),
    );
  assert.deepEqual(await actions(), { first: "mark", second: null });
  await assert.rejects(choose(false), statusError(409));
  assert.equal((await choose(true)).message, "Marked as an OG volunteer.");
  let saved = await status();
  assert.deepEqual([saved.og, saved.approvedBy], [1, organizer.id]);
  assert.deepEqual(await actions(), { first: "unmark", second: null });
  assert.deepEqual(await categories("first", "second"), {
    first: "outreach-volunteer",
    second: "outreach-volunteer",
  });
  await assert.rejects(choose(false, 0), statusError(409));
  assert.equal((await choose(false)).message, "OG volunteer mark removed.");
  saved = await status();
  assert.deepEqual([saved.og, saved.approvedBy], [0, null]);
  assert.equal(await finishFirstPatrols(env.DB, firstEnd - 1), 0);

  // Once that patrol is over, someone who was never new can still be corrected.
  await env.DB.prepare("UPDATE event SET starts_at=? WHERE id='first'")
    .bind(Date.now() - 3 * day)
    .run();
  assert.equal(await finishFirstPatrols(env.DB), 1);
  await assert.rejects(choose(false), statusError(409));
  assert.deepEqual(await actions(), { first: "mark", second: null });
  await choose(true);
  assert.deepEqual(await categories("first", "second"), {
    first: "outreach-volunteer",
    second: "outreach-volunteer",
  });
  // Undoing it shows them as new on that patrol only.
  assert.deepEqual(await actions(), { first: "unmark", second: null });
  await choose(false);
  assert.deepEqual(await categories("first", "second"), {
    first: "new-volunteer",
    second: "outreach-volunteer",
  });
  saved = await status();
  assert.deepEqual([saved.og, saved.approvedBy], [1, volunteer.id]);
  assert.equal(await count("event_notification"), 0);
  assert.deepEqual(
    (
      await env.DB.prepare(
        "SELECT actor_id AS actor, action, changed_fields AS fields FROM audit_log",
      ).all()
    ).results,
    Array(4).fill({
      actor: organizer.id,
      action: "approval_changed",
      fields: '["patrolApproved"]',
    }),
  );
});

test("only organizers with a current session can mark an OG volunteer, and only for approved applications", async () => {
  const { organizer, volunteer, status } = await newVolunteerFixture();
  const input = { userId: volunteer.id, version: 0, og: true };
  await assert.rejects(
    setOgVolunteer(env.DB, volunteer, input),
    statusError(403),
  );
  for (const [invalidate, restore] of [
    [
      "UPDATE volunteer_status SET registration_approved=0 WHERE user_id='patrol-new-volunteer'",
      "UPDATE volunteer_status SET registration_approved=1 WHERE user_id='patrol-new-volunteer'",
    ],
    [
      "UPDATE session SET expires_at=0 WHERE user_id='patrol-organizer'",
      `UPDATE session SET expires_at=${Date.now() + 3_600_000} WHERE user_id='patrol-organizer'`,
    ],
  ]) {
    await env.DB.prepare(invalidate).run();
    await assert.rejects(
      setOgVolunteer(env.DB, organizer, input),
      statusError(409),
    );
    await env.DB.prepare(restore).run();
  }
  assert.equal((await status()).og, 0);
  const attempts = await Promise.allSettled(
    [1, 2].map(() => setOgVolunteer(env.DB, organizer, input)),
  );
  assert.deepEqual(attempts.map(({ status }) => status).sort(), [
    "fulfilled",
    "rejected",
  ]);
});

test("new volunteers see and book every patrol and roster once their application is complete, whatever it was stored as", async () => {
  const organizer = await draftActor("visibility-organizer");
  const actor = {
    ...(await draftActor("visibility-volunteer")),
    applicationSubmitted: true,
    applicationApproved: true,
    active: true,
    patrolApproved: true,
  };
  await saveProfile(env.DB, actor.id, {
    ...completeAnswers(),
    codeOfConductAccepted: true,
  });
  await env.DB.batch([
    env.DB.prepare("UPDATE user SET role='organizer' WHERE id=?").bind(
      organizer.id,
    ),
    env.DB.prepare(
      "UPDATE volunteer_status SET registration_approved=1, patrol_approved=1, approved_by=?, approved_at=0 WHERE user_id=?",
    ).bind(organizer.id, actor.id),
  ]);
  const fixtures = [
    ["legacy-orientation", "orientation", null],
    ["included-orientation", "patrol", 1],
    ["excluded-orientation", "orientation", 0],
    ["regular-patrol", "patrol", 0],
  ] as const;
  const ids = fixtures.map(([id]) => id);
  await env.DB.batch(
    fixtures.map(([id, type, includesOrientation]) =>
      env.DB.prepare(
        `INSERT INTO event (id, type, includes_orientation, starts_at, meeting_point, spots, created_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'Meeting point', 8, ?, 0, 0)`,
      ).bind(
        id,
        type,
        includesOrientation,
        Date.now() + 86_400_000,
        organizer.id,
      ),
    ),
  );
  for (const id of ids) await changeSignup(env.DB, actor, id, "join");
  assert.equal((await listEvents(env.DB, actor)).length, 4);
  assert.equal((await listPublicRosters(env.DB, actor, ids)).people.length, 4);

  await env.DB.prepare(
    "UPDATE volunteer_status SET patrol_approved=0 WHERE user_id=?",
  )
    .bind(actor.id)
    .run();
  const incompleteNewVolunteer = { ...actor, patrolApproved: false };
  assert.deepEqual(await listEvents(env.DB, incompleteNewVolunteer), []);
  await assert.rejects(
    changeSignup(env.DB, incompleteNewVolunteer, "regular-patrol", "join"),
    statusError(403),
  );
  await env.DB.prepare(
    "UPDATE profile SET naloxone_completed_at=0 WHERE user_id=?",
  )
    .bind(actor.id)
    .run();
  await completeLocalApplicationStep(env.DB, actor, "discord");
  const newVolunteer = {
    ...incompleteNewVolunteer,
    naloxoneCompleted: true,
    naloxoneCompletedAt: 0,
    applicationComplete: isApplicationComplete(
      await loadApplicationProgress(env.DB, actor.id),
    ),
  };
  const expected = [...ids].sort();
  for (const view of ["volunteer", "manage"] as const) {
    const events = await listEvents(
      env.DB,
      newVolunteer,
      "regular-patrol",
      view,
    );
    assert.deepEqual(events.map((row) => row.id).sort(), expected);
  }
  assert.deepEqual(
    (await listPublicRosters(env.DB, newVolunteer, ids)).people
      .map((row) => row.eventId)
      .sort(),
    expected,
  );
  await changeSignup(env.DB, newVolunteer, "regular-patrol", "cancel");
  await changeSignup(env.DB, newVolunteer, "regular-patrol", "join");
  await env.DB.batch([
    env.DB.prepare("UPDATE user SET role='organizer' WHERE id=?").bind(
      actor.id,
    ),
    env.DB.prepare(
      "UPDATE volunteer_status SET registration_approved=0 WHERE user_id=?",
    ).bind(actor.id),
  ]);
  const manager = {
    ...newVolunteer,
    role: "organizer" as const,
    applicationApproved: false,
  };
  for (const view of ["volunteer", "manage"] as const)
    assert.equal(
      (await listEvents(env.DB, manager, undefined, view)).length,
      4,
    );
  assert.equal(
    (await listPublicRosters(env.DB, manager, ids)).people.length,
    4,
  );
});

test("new volunteers can concurrently book multiple patrols and rebook while another booking is closed or hidden", async () => {
  const actor = {
    ...(await draftActor("orientation-volunteer")),
    applicationSubmitted: true,
    applicationComplete: true,
    naloxoneCompleted: true,
    naloxoneCompletedAt: 0,
    applicationApproved: true,
    active: true,
  };
  const eventIds = ["orientation-one", "orientation-two"];
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO profile (
      user_id, preferred_name, phone, birth_date, emergency_contact_name,
      emergency_contact_phone, emergency_contact_relationship, heard_about_us,
      motivation, teams, medical_certification, training_experience, registered_at, naloxone_completed_at, updated_at
    ) VALUES (?, 'Volunteer', '555', '2000-01-01', 'Contact', '555', 'Friend', 'Friend', 'Help', '[]', 'None', 'None', 0, 0, 0)`,
    ).bind(actor.id),
    env.DB.prepare(
      "INSERT INTO volunteer_status (user_id, registration_approved, updated_at) VALUES (?, 1, 0)",
    ).bind(actor.id),
    ...eventIds.map((id) =>
      env.DB.prepare(
        `INSERT INTO event (id, type, starts_at, meeting_point, spots, created_by, created_at, updated_at)
        VALUES (?, 'orientation', ?, 'Meeting point', 4, ?, 0, 0)`,
      ).bind(id, Date.now() + 86_400_000, actor.id),
    ),
  ]);
  const attempts = await Promise.all(
    eventIds.map((id) => changeSignup(env.DB, actor, id, "join")),
  );
  assert.equal(attempts.length, 2);
  const events = await listEvents(env.DB, actor);
  assert.equal(events.filter((item) => item.signedUp).length, 2);
  const [booked, other] = events;
  await changeSignup(env.DB, actor, booked.id, "cancel");
  assert.equal(
    (await listEvents(env.DB, actor)).filter((item) => item.signedUp).length,
    1,
  );
  // Another existing booking never blocks registration, even when it is hidden.
  await env.DB.prepare("UPDATE event SET open=0, hidden=1 WHERE id=?")
    .bind(other.id)
    .run();
  await changeSignup(env.DB, actor, booked.id, "join");
  assert.equal(
    (await listEvents(env.DB, actor)).filter((item) => item.signedUp).length,
    2,
  );
  await env.DB.prepare("UPDATE event SET cancelled_at=1 WHERE id=?")
    .bind(other.id)
    .run();
  await changeSignup(env.DB, actor, booked.id, "cancel");
  await changeSignup(env.DB, actor, booked.id, "join");
  await env.DB.prepare("UPDATE event SET starts_at=0 WHERE id=?")
    .bind(booked.id)
    .run();
  await env.DB.prepare(
    "UPDATE event SET open=1, hidden=0, cancelled_at=NULL WHERE id=?",
  )
    .bind(other.id)
    .run();
  await changeSignup(env.DB, actor, other.id, "cancel");
  await changeSignup(env.DB, actor, other.id, "join");
});

test("D1 saves partial private drafts without submitting, approving or auditing them", async () => {
  const actor = await draftActor();
  assert.equal(await loadApplicationDraft(env.DB, actor.id), null);
  const saved = await saveApplicationDraft(env.DB, actor, draftInput(actor));
  assert.deepEqual(await loadApplicationDraft(env.DB, actor.id), saved);
  assert.equal(saved.answers.firstName, "  Draft name ");
  assert.equal(await hasApplied(env.DB, actor.id), false);
  assert.equal(
    await env.DB.prepare("SELECT 1 FROM volunteer_status").first(),
    null,
  );
  assert.equal(await env.DB.prepare("SELECT 1 FROM audit_log").first(), null);
  assert.equal(
    await env.DB.prepare("SELECT name FROM user WHERE id=?")
      .bind(actor.id)
      .first("name"),
    "Unsubmitted",
  );
});

test("D1 draft revisions reject stale/concurrent writers and recheck session ownership", async () => {
  const actor = await draftActor();
  const first = await saveApplicationDraft(env.DB, actor, draftInput(actor));
  await assert.rejects(
    saveApplicationDraft(env.DB, actor, draftInput(actor)),
    statusError(409),
  );
  const results = await Promise.allSettled([
    saveApplicationDraft(env.DB, actor, {
      ...draftInput(actor, first.revision),
      answers: { firstName: "Device one" },
    }),
    saveApplicationDraft(env.DB, actor, {
      ...draftInput(actor, first.revision),
      answers: { firstName: "Device two" },
    }),
  ]);
  assert.equal(
    results.filter((result) => result.status === "fulfilled").length,
    1,
  );
  await assert.rejects(
    saveApplicationDraft(env.DB, actor, {
      ...draftInput(actor),
      userId: "another-user",
    }),
    statusError(403),
  );
  await env.DB.prepare("DELETE FROM session WHERE id=?")
    .bind(actor.sessionId)
    .run();
  const latest = await loadApplicationDraft(env.DB, actor.id);
  await assert.rejects(
    saveApplicationDraft(env.DB, actor, draftInput(actor, latest!.revision)),
    statusError(401),
  );
  assert.deepEqual(await loadApplicationDraft(env.DB, actor.id), latest);
});

test("submission atomically removes drafts; failed submissions retain them and late autosaves cannot recreate them", async () => {
  const actor = await draftActor();
  const saved = await saveApplicationDraft(env.DB, actor, draftInput(actor));
  await assert.rejects(saveProfile(env.DB, actor.id, {}), statusError(400));
  assert.deepEqual(await loadApplicationDraft(env.DB, actor.id), saved);
  const answers = draftProfileValues(
    applicationDraftAnswersSchema.parse({
      firstName: "Draft",
      lastName: "Volunteer",
      phone: "604-555-0100",
      birthDate: "1995-01-01",
      emergencyName: "Contact",
      emergencyPhone: "604-555-0101",
      emergencyRelationship: "Friend",
      heardAboutUsSources: ["internet"],
      motivation: "I want to help.",
      teams: ["outreach"],
      training: ["none"],
    }),
  );
  await assert.rejects(
    saveProfile(env.DB, actor.id, {
      ...answers,
      teams: [],
      codeOfConductAccepted: true,
    }),
    statusError(400),
  );
  assert.deepEqual(await loadApplicationDraft(env.DB, actor.id), saved);
  await saveProfile(env.DB, actor.id, {
    ...answers,
    codeOfConductAccepted: true,
  });
  const submission = await loadSubmittedApplication(env.DB, actor.id);
  assert.ok(submission);
  assert.deepEqual(submission.answers, answers);
  assert.equal(submission.email, `${actor.id}@example.org`);
  assert.equal(submission.codeOfConductVersion, codeOfConductVersion);
  const context = await env.DB.prepare(
    "SELECT registered_at, code_of_conduct_accepted_at FROM profile WHERE user_id=?",
  )
    .bind(actor.id)
    .first();
  assert.equal(Date.parse(submission.submittedAt), context?.registered_at);
  assert.equal(
    Date.parse(submission.codeOfConductAcceptedAt),
    context?.code_of_conduct_accepted_at,
  );
  await env.DB.prepare("UPDATE user SET email=? WHERE id=?")
    .bind("changed@example.org", actor.id)
    .run();
  for (const name of [
    { firstName: "" },
    { lastName: null },
    { middleNames: "a".repeat(201) },
  ])
    await assert.rejects(
      saveProfile(
        env.DB,
        actor.id,
        { ...answers, ...name },
        { actor, baseline: answers, intent: "edit" },
      ),
      statusError(400),
    );
  await saveProfile(
    env.DB,
    actor.id,
    {
      ...answers,
      firstName: "  Changed first  ",
      middleNames: " Changed middle ",
      lastName: " Changed last ",
      preferredName: "",
      phone: "604-555-0199",
      emergencyName: "Changed contact",
      medicalConditions: "Changed safety answer",
      teams: ["outreach", "non-patrol"],
      training: ["naloxone-administration"],
    },
    { actor, baseline: answers, intent: "edit" },
  );
  const latest = (await loadProfile(env.DB, actor.id))!;
  assert.equal(latest.phone, "604-555-0199");
  assert.equal(latest.firstName, "Changed first");
  assert.equal(latest.middleNames, "Changed middle");
  assert.equal(latest.lastName, "Changed last");
  assert.equal(
    await env.DB.prepare("SELECT name FROM user WHERE id=?")
      .bind(actor.id)
      .first("name"),
    "Changed first C.",
  );
  const organizer: Actor = {
    ...(await draftActor("snapshot-reviewer")),
    role: "organizer",
    applicationSubmitted: true,
    active: true,
    applicationApproved: true,
  };
  await saveProfile(env.DB, organizer.id, {
    ...answers,
    codeOfConductAccepted: true,
  });
  await env.DB.prepare("UPDATE user SET role='organizer' WHERE id=?")
    .bind(organizer.id)
    .run();
  await env.DB.prepare(
    "UPDATE volunteer_status SET registration_approved=1 WHERE user_id=?",
  )
    .bind(organizer.id)
    .run();
  const review = await viewVolunteerProfile(env.DB, organizer, actor.id);
  assert.deepEqual(review?.answers, latest);
  const directory = await listApplications(env.DB, organizer, "Changed last");
  assert.equal(
    directory.rows.find(({ id }) => id === actor.id)?.name,
    "Changed first C.",
  );
  assert.deepEqual(review?.submission, submission);
  assert.deepEqual(
    await loadSubmittedApplication(env.DB, actor.id),
    submission,
  );
  assert.equal(await loadSubmittedApplication(env.DB, "another-user"), null);
  await assert.rejects(
    env.DB.prepare(
      "UPDATE profile SET submitted_application=NULL WHERE user_id=?",
    )
      .bind(actor.id)
      .run(),
    /submitted_application_immutable/,
  );
  assert.equal(await loadApplicationDraft(env.DB, actor.id), null);
  for (const revision of [saved.revision, null])
    await assert.rejects(
      saveApplicationDraft(env.DB, actor, draftInput(actor, revision)),
      statusError(410),
    );
});

test("deleting an account cascades to its private application draft", async () => {
  const actor = await draftActor();
  await saveApplicationDraft(env.DB, actor, draftInput(actor));
  await env.DB.prepare("DELETE FROM user WHERE id=?").bind(actor.id).run();
  assert.equal(await loadApplicationDraft(env.DB, actor.id), null);
});

test("new local applications preserve old fixtures; deletion protects only manual presets, last organizers and references", async () => {
  const original = await draftActor("local-account-user-not-applied");
  const answers = {
    ...draftProfileValues(
      applicationDraftAnswersSchema.parse({
        firstName: "Preserved",
        lastName: "Application",
        phone: "604-555-0100",
        birthDate: "1995-01-01",
        emergencyName: "Contact",
        emergencyPhone: "604-555-0101",
        emergencyRelationship: "Friend",
        heardAboutUsSources: ["internet"],
        motivation: "I want to help.",
        teams: ["outreach"],
        training: ["none"],
      }),
    ),
    codeOfConductAccepted: true,
  };
  await saveProfile(env.DB, original.id, answers);
  const snapshot = await loadSubmittedApplication(env.DB, original.id);
  const fresh = await createDisposableAccount(env.DB);
  await createDisposableAccount(env.DB);
  assert.equal(await loadProfile(env.DB, fresh), null);
  assert.equal(await loadApplicationDraft(env.DB, fresh), null);
  assert.equal(await deleteLocalAccount(env.DB, fresh), true);
  assert.deepEqual(
    await loadSubmittedApplication(env.DB, original.id),
    snapshot,
  );
  // Ordinary sign-in accounts have neither the application prefix nor a marker.
  const { id } = await draftActor("ordinary-local-account");
  await saveProfile(env.DB, id, answers);
  const organizer = await draftActor("protected-organizer");
  await saveProfile(env.DB, organizer.id, answers);
  await env.DB.prepare("UPDATE user SET role='organizer' WHERE id=?")
    .bind(organizer.id)
    .run();
  await assert.rejects(
    deleteLocalAccount(env.DB, organizer.id),
    (error: unknown) =>
      error instanceof Error &&
      /last_organizer/.test(`${error.message} ${error.cause}`),
  );
  assert.ok(await loadProfile(env.DB, organizer.id));
  // An unreferenced organizer can be deleted while another active one remains.
  await env.DB.prepare(
    "UPDATE user SET role='organizer', name='1 1', email='changed@example.org' WHERE id=?",
  )
    .bind(id)
    .run();
  await env.DB.prepare(
    `INSERT INTO event (id, type, starts_at, meeting_point, spots, created_by, created_at, updated_at)
    VALUES ('protected-event', 'orientation', 0, 'Meeting point', 4, ?, 0, 0)`,
  )
    .bind(id)
    .run();
  const audit = () =>
    env.DB.prepare("SELECT count(*) AS n FROM audit_log WHERE subject_id=?")
      .bind(id)
      .first();
  const before = await audit();
  await assert.rejects(deleteLocalAccount(env.DB, id));
  assert.deepEqual(await audit(), before); // No partial child deletion on FK failure.
  assert.ok(await loadProfile(env.DB, id));
  assert.equal(
    await env.DB.prepare("SELECT role FROM user WHERE id=?")
      .bind(id)
      .first("role"),
    "organizer",
  );
  await env.DB.prepare("DELETE FROM event WHERE id='protected-event'").run();
  assert.equal(await deleteLocalAccount(env.DB, id), true);
  assert.equal(await loadProfile(env.DB, id), null);
  assert.deepEqual(
    await loadSubmittedApplication(env.DB, original.id),
    snapshot,
  );
  // The saved old Not applied fixture is deletable too, unlike the virtual choice.
  assert.equal(await deleteLocalAccount(env.DB, original.id), true);
  assert.equal(await loadSubmittedApplication(env.DB, original.id), null);
  assert.equal(await deleteLocalAccount(env.DB, original.id), false);
  await env.DB.batch(localEventFixtures().map((sql) => env.DB.prepare(sql)));
  assert.equal(
    await deleteLocalAccount(env.DB, "local-fixture-user-casey"),
    true,
  );
  assert.equal(await loadProfile(env.DB, "local-fixture-user-casey"), null);
  await env.DB.batch(localAccountFixtures().map((sql) => env.DB.prepare(sql)));
  // Renaming a preset cannot remove protection; ordinary names/roles above do not add it.
  await env.DB.prepare(
    "UPDATE user SET name='Renamed preset' WHERE id LIKE 'local-account-v2-user-%'",
  ).run();
  const snapshotTables = () =>
    Promise.all(
      ["user", "profile", "volunteer_status", "session", "audit_log"].map(
        async (table) =>
          (await env.DB.prepare(`SELECT * FROM ${table} ORDER BY 1`).all())
            .results,
      ),
    );
  const beforePresets = await snapshotTables();
  for (const { id } of manualAccountPresets) {
    await assert.rejects(deleteLocalAccount(env.DB, id), statusError(403));
    assert.deepEqual(await snapshotTables(), beforePresets);
  }
  // A historical seeded ID remains protected after its preset key is renamed.
  const retiredPreset = await draftActor("local-account-user-medic-orientee");
  await saveProfile(env.DB, retiredPreset.id, answers);
  const retiredSubmission = await loadSubmittedApplication(
    env.DB,
    retiredPreset.id,
  );
  await assert.rejects(
    deleteLocalAccount(env.DB, retiredPreset.id),
    statusError(403),
  );
  assert.deepEqual(
    await loadSubmittedApplication(env.DB, retiredPreset.id),
    retiredSubmission,
  );
});

test("manual presets resolve real application completion, event access and roster categories", async () => {
  const now = Date.now();
  await env.DB.batch(
    localAccountFixtures(now).map((sql) => env.DB.prepare(sql)),
  );
  const { users, next } = await listLocalAccounts(env.DB);
  assert.equal(users.length, manualAccountPresets.length);
  assert.equal(next, null);
  const actors = new Map<string, Actor>();
  for (const preset of manualAccountPresets) {
    const row = users.find(({ id }) => id === preset.id)!;
    const progress = await loadApplicationProgress(env.DB, preset.id);
    const complete = isApplicationComplete(progress);
    assert.equal(
      complete,
      !preset.draft && preset.naloxoneCompleted && preset.applicationApproved,
      preset.label,
    );
    if (complete) {
      assert.ok(progress.submittedAt! <= progress.naloxoneCompletedAt!);
      assert.ok(
        progress.naloxoneCompletedAt! <= progress.applicationApprovedAt!,
      );
    }
    const sessionId = `preset-session-${preset.key}`;
    await env.DB.prepare(
      "INSERT INTO session (id,user_id,token,expires_at,created_at,updated_at) VALUES (?,?,?,?,?,?)",
    )
      .bind(sessionId, row.id, sessionId, now + 60_000, now, now)
      .run();
    const actor: Actor = {
      id: row.id,
      name: row.name,
      sessionId,
      role: row.role,
      applicationSubmitted: row.state.submittedAt !== null,
      applicationComplete: complete,
      naloxoneCompleted: row.state.naloxoneCompletedAt !== null,
      applicationApproved: row.state.applicationApproved,
      patrolApproved: row.state.patrolApproved,
      active: row.state.active,
      twoFactorEnabled: false,
      twoFactorVerified: false,
    };
    actors.set(preset.key, actor);
    const events = await listEvents(env.DB, actor, undefined, "volunteer");
    // The recurring dates are open to everyone with access.
    const seriesDates = events.filter(
      (event) => event.seriesId === "local-account-v2-series-orientation",
    ).length;
    if (complete && actor.active) assert.ok(seriesDates >= 4, preset.label);
    assert.equal(
      events.length - seriesDates,
      !complete || !actor.active ? 0 : 2,
      preset.label,
    );
  }
  assert.equal(
    users.find(({ id }) => id === localAccountUserId("medic"))!.state
      .medicEligible,
    true,
  );
  assert.equal(
    users.find(({ id }) => id === localAccountUserId("medic-new-volunteer"))!
      .state.medicEligible,
    false,
  );
  assert.equal(
    users.find(({ id }) => id === localAccountUserId("orientation-attended"))!
      .state.patrolApproved,
    false,
  );
  assert.ok(await loadApplicationDraft(env.DB, localAccountUserId("draft")));
  assert.equal(actors.get("organizer")!.applicationApproved, true);
  assert.equal(actors.get("organizer")!.patrolApproved, true);
  const volunteers = await listVolunteers(env.DB, actors.get("organizer")!);
  assert.deepEqual(
    ["medic-new-volunteer", "medic", "patrol"].map(
      (key) =>
        volunteers.rows.find(({ id }) => id === localAccountUserId(key))!
          .category,
    ),
    ["new-volunteer", "medic", "outreach-volunteer"],
  );
  await changeSignup(
    env.DB,
    actors.get("organizer")!,
    "local-account-v2-event-patrol",
    "join",
  );
  await changeSignup(
    env.DB,
    actors.get("organizer")!,
    "local-account-v2-event-patrol",
    "cancel",
  );
  await changeSignup(
    env.DB,
    actors.get("medic")!,
    "local-account-v2-event-patrol",
    "join",
  );
  await changeSignup(
    env.DB,
    actors.get("patrol")!,
    "local-account-v2-event-patrol",
    "join",
  );
  // Jo is already booked alongside the long-name orientation sample.
  const roster = await listPublicRosters(env.DB, actors.get("organizer")!, [
    "local-account-v2-event-patrol",
    "local-account-v2-event-orientation",
  ]);
  assert.deepEqual(roster.people.map(({ category }) => category).sort(), [
    "medic",
    "new-volunteer",
    "new-volunteer",
    "outreach-volunteer",
  ]);

  const before = await loadSubmittedApplication(
    env.DB,
    localAccountUserId("medic"),
  );
  await env.DB.prepare(
    "UPDATE volunteer_status SET registration_approved=0 WHERE user_id=?",
  )
    .bind(localAccountUserId("medic"))
    .run();
  const changed = (await listLocalAccounts(env.DB)).users.find(
    ({ id }) => id === localAccountUserId("medic"),
  )!;
  assert.equal(changed.state.applicationApproved, false);
  assert.equal(changed.state.medicEligible, false);
  await env.DB.batch(
    localAccountFixtures(now + 1000).map((sql) => env.DB.prepare(sql)),
  );
  assert.equal(
    (await loadApplicationProgress(env.DB, changed.id)).applicationApproved,
    false,
  );
  assert.deepEqual(await loadSubmittedApplication(env.DB, changed.id), before);
});

test("state buttons reset one temporary account without accumulating saved accounts or changing saved work", async () => {
  const saved = await draftActor("saved-account");
  await saveProfile(env.DB, saved.id, {
    ...completeAnswers(),
    codeOfConductAccepted: true,
  });
  const original = await loadSubmittedApplication(env.DB, saved.id);
  const slot = crypto.randomUUID();
  const id = await resetAccountState(env.DB, "draft", slot);
  const firstDraft = await loadApplicationDraftState(env.DB, id);
  assert.ok(firstDraft.draft);
  const sessionId = "temporary-session";
  await env.DB.prepare(
    "INSERT INTO session (id,user_id,token,expires_at,created_at,updated_at) VALUES (?,?,?,?,0,0)",
  )
    .bind(sessionId, id, sessionId, Date.now() + 60_000)
    .run();
  const actor: Actor = { ...saved, id, sessionId };
  for (const step of ["form", "naloxone", "discord", "review"] as const)
    await completeLocalApplicationStep(env.DB, actor, step);
  assert.ok(isApplicationComplete(await loadApplicationProgress(env.DB, id)));
  const count = await env.DB.prepare("SELECT count(*) AS n FROM user").first(
    "n",
  );
  for (let attempt = 0; attempt < 5; attempt++) {
    assert.equal(await resetAccountState(env.DB, "draft", slot), id);
    assert.equal(await loadProfile(env.DB, id), null);
    const reset = await loadApplicationDraftState(env.DB, id);
    assert.ok(reset.draft);
    assert.notEqual(reset.generation, firstDraft.generation);
    assert.equal(reset.draft.answers.firstName, "Casey");
    assert.equal(
      await env.DB.prepare("SELECT count(*) AS n FROM user").first("n"),
      count,
    );
    assert.deepEqual(
      (await listLocalAccounts(env.DB)).users.map((user) => user.id),
      [saved.id],
    );
  }
  assert.equal(
    await env.DB.prepare("SELECT count(*) AS n FROM session WHERE user_id=?")
      .bind(id)
      .first("n"),
    0,
  );
  assert.deepEqual(await loadSubmittedApplication(env.DB, saved.id), original);
  assert.equal(
    await env.DB.prepare("SELECT count(*) AS n FROM event_notification").first(
      "n",
    ),
    0,
  );
});

test("every reusable state resolves its declared milestones, permissions and attendance without creating more identities", async () => {
  const slot = crypto.randomUUID();
  let id = "";
  for (const preset of [...manualAccountPresets, ...manualAccountPresets]) {
    const next = await resetAccountState(env.DB, preset.key, slot);
    if (id) assert.equal(next, id);
    else id = next;
    const progress = await loadApplicationProgress(env.DB, id);
    assert.equal(progress.submittedAt !== null, !preset.draft, preset.key);
    assert.equal(
      progress.naloxoneCompletedAt !== null,
      preset.naloxoneCompleted,
      preset.key,
    );
    assert.equal(
      progress.applicationApproved,
      preset.applicationApproved,
      preset.key,
    );
    const row = await env.DB.prepare(
      `SELECT u.role,v.active,v.patrol_approved,
      EXISTS(SELECT 1 FROM application_draft WHERE user_id=u.id) AS hasDraft,
      EXISTS(SELECT 1 FROM signup s JOIN event e ON e.id=s.event_id WHERE s.user_id=u.id
        AND s.status='confirmed' AND e.starts_at<=?) AS patrolAttended,
      EXISTS(SELECT 1 FROM signup s JOIN event e ON e.id=s.event_id WHERE s.user_id=u.id
        AND s.status='confirmed' AND e.starts_at>?) AS patrolBooked,
      EXISTS(SELECT 1 FROM json_each(p.teams) WHERE value='medic') AS medicSelected
      FROM user u LEFT JOIN volunteer_status v ON v.user_id=u.id LEFT JOIN profile p ON p.user_id=u.id WHERE u.id=?`,
    )
      .bind(Date.now(), Date.now(), id)
      .first<{
        role: string;
        active: number | null;
        patrol_approved: number | null;
        hasDraft: number;
        patrolAttended: number;
        patrolBooked: number;
        medicSelected: number;
      }>();
    assert.ok(row);
    assert.equal(row.role, preset.role, preset.key);
    assert.equal(
      Boolean(row.patrolAttended),
      preset.registration === "attended",
      preset.key,
    );
    assert.equal(
      Boolean(row.patrolBooked),
      preset.registration === "booked",
      preset.key,
    );
    const actual = developmentAccountStatus({
      ...progress,
      hasDraft: Boolean(row.hasDraft),
      active: Boolean(row.active),
      patrolApproved: Boolean(row.patrol_approved),
      patrolAttended: Boolean(row.patrolAttended),
      patrolBooked: Boolean(row.patrolBooked),
      medicSelected: Boolean(row.medicSelected),
      medicEligible: Boolean(
        row.medicSelected &&
        row.patrol_approved &&
        row.active &&
        progress.applicationApproved,
      ),
      twoFactorEnabled: false,
    });
    assert.equal(actual, developmentPresetStatus(preset), preset.key);
    assert.equal(
      await env.DB.prepare("SELECT count(*) AS n FROM user").first("n"),
      2,
    );
    assert.deepEqual((await listLocalAccounts(env.DB)).users, []);
  }
  await resetAccountState(env.DB, "not-applied", slot);
  assert.equal(await loadApplicationDraft(env.DB, id), null);
  assert.equal(await loadProfile(env.DB, id), null);
  assert.equal(
    await env.DB.prepare("SELECT count(*) AS n FROM user").first("n"),
    2,
  );
});

test("browser sandboxes are separate and reserved ID collisions cannot reset saved accounts", async () => {
  const a = crypto.randomUUID(),
    b = crypto.randomUUID();
  const [first, second] = await Promise.all([
    resetAccountState(env.DB, "draft", a),
    resetAccountState(env.DB, "applied", b),
  ]);
  assert.notEqual(first, second);
  assert.ok(await loadApplicationDraft(env.DB, first));
  assert.ok(await loadProfile(env.DB, second));
  const collision = crypto.randomUUID(),
    saved = await draftActor(`local-state-${collision}`);
  await assert.rejects(
    resetAccountState(env.DB, "draft", collision),
    statusError(409),
  );
  assert.equal(
    await env.DB.prepare("SELECT count(*) AS n FROM session WHERE user_id=?")
      .bind(saved.id)
      .first("n"),
    1,
  );
});

test("development account state listing paginates without exposing draft answers or submission snapshots", async () => {
  await env.DB.batch(
    Array.from({ length: 105 }, (_, index) => {
      const id = `account-${String(index).padStart(3, "0")}`;
      return env.DB.prepare(
        "INSERT INTO user (id,name,email,created_at,updated_at) VALUES (?,?,?,0,0)",
      ).bind(id, id, `${id}@example.org`);
    }),
  );
  const first = await listLocalAccounts(env.DB);
  assert.equal(first.users.length, 100);
  assert.equal(first.next, "account-099");
  const second = await listLocalAccounts(env.DB, first.next!);
  assert.equal(second.users.length, 5);
  assert.equal(second.users[0].id, "account-100");
  assert.equal(second.next, null);
  assert.deepEqual(Object.keys(first.users[0]).sort(), [
    "email",
    "id",
    "name",
    "role",
    "state",
  ]);
  assert.equal(first.users[0].state.submittedAt, null);
  assert.equal(first.users[0].state.active, false);
});

async function seedMedic(
  id: string,
  expiry: string,
  {
    active = 1,
    verified = 1,
    teams = '["medic"]',
    certifications = '["advanced-first-aid"]',
  } = {},
) {
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?, 'Medic', ?, ?, 0, 0)",
    ).bind(id, `${id}@example.org`, verified),
    env.DB.prepare(
      `INSERT INTO profile (
      user_id, preferred_name, phone, birth_date, emergency_contact_name,
      emergency_contact_phone, emergency_contact_relationship, heard_about_us,
      motivation, teams, medical_certification, medical_certifications, medical_certification_expiry,
      training_experience, registered_at, updated_at
    ) VALUES (?, 'Medic', '555', '2000-01-01', 'Contact', '555', 'Friend', 'Friend', 'Help', ?, 'Legacy text', ?, ?, 'None', 0, 0)`,
    ).bind(id, teams, certifications, expiry),
    env.DB.prepare(
      "INSERT INTO volunteer_status (user_id, active, updated_at) VALUES (?, ?, 0)",
    ).bind(id, active),
  ]);
}

test("medic reminder dates respect Vancouver midnight/DST, expiry day, 30-day warning and bounded catch-up", async () => {
  const now = Date.parse("2026-10-16T06:59:59Z"); // Still October 15 in Vancouver.
  assert.deepEqual(medicNotificationDates(now), {
    today: "2026-10-15",
    warningThrough: "2026-11-14",
    expiredSince: "2026-10-08",
  });
  assert.equal(
    medicNotificationDates(Date.parse("2026-11-01T07:00:00Z")).today,
    "2026-11-01",
  );
  assert.equal(
    medicNotificationDates(Date.parse("2026-11-01T10:00:00Z")).warningThrough,
    "2026-12-01",
  );
  assert.equal(
    medicNotificationDates(Date.parse("2028-02-29T08:00:00Z")).warningThrough,
    "2028-03-30",
  );
  await seedMedic("warning", "2026-11-14");
  await seedMedic("too-early", "2026-11-15");
  await seedMedic("expiry-day", "2026-10-15");
  await seedMedic("yesterday", "2026-10-14");
  await seedMedic("seven-days", "2026-10-08");
  await seedMedic("ancient", "2020-01-01");
  await seedMedic("eight-days", "2026-10-07");
  await seedMedic("inactive", "2026-11-14", { active: 0 });
  await seedMedic("unverified", "2026-11-14", { verified: 0 });
  await seedMedic("outreach", "2026-11-14", { teams: '["outreach"]' });
  await seedMedic("free-text-only", "2026-11-14", { certifications: "[]" });
  await seedMedic("unknown-cert", "2026-11-14", {
    certifications: '["unknown"]',
  });
  await seedMedic("bad-json", "2026-11-14", { certifications: "not json" });
  await seedMedic("bad-date", "2026-11-00");
  assert.equal(await queueMedicCertificationNotifications(env.DB, now), 4);
  assert.equal(await queueMedicCertificationNotifications(env.DB, now), 0);
  const rows = await env.DB.prepare(
    "SELECT user_id, kind FROM medic_certification_notification ORDER BY user_id",
  ).all();
  assert.deepEqual(rows.results, [
    { user_id: "expiry-day", kind: "warning" },
    { user_id: "seven-days", kind: "expired" },
    { user_id: "warning", kind: "warning" },
    { user_id: "yesterday", kind: "expired" },
  ]);
  await queueMedicCertificationNotifications(env.DB, now + 1000);
  const due = await pendingMedicNotifications(env.DB, now + 1000, 20);
  assert.equal(
    due.some(
      (row) => row.email === "expiry-day@example.org" && row.kind === "expired",
    ),
    true,
  );
  assert.equal(
    due.some(
      (row) => row.email === "expiry-day@example.org" && row.kind === "warning",
    ),
    false,
  );
});

test("medic mail deduplicates concurrent runs and renewals; rejected retries keep the frozen payload and unclear sends are never retried", async () => {
  const now = Date.parse("2026-10-15T16:00:00Z");
  const bindings = {
    DB: env.DB,
    APP_ENV: "production",
    AUTH_BASE_URL: "https://afterhoursoutreach.ca",
    BETTER_AUTH_SECRET: "runtime-only-medic-test-secret",
    EMAIL: emailSender(),
  };
  await seedMedic("medic", "2026-11-14");
  let failure: string | undefined;
  const provider = emailSender(() => {
    if (failure) throw emailError(failure);
  });
  const calls = () => provider.send.mock.calls.length;
  const run = (discover = true, time = now) =>
    processMedicCertificationNotifications(bindings, discover, provider, time);
  await Promise.all([run(), run()]);
  await run();
  assert.equal(calls(), 1);
  assert.match(String(provider.messages[0].text), /2026-11-14/);
  assert.deepEqual(provider.messages[0].from, {
    name: "After Hours Outreach",
    email: "info@afterhoursoutreach.ca",
  });

  await env.DB.prepare(
    "UPDATE profile SET medical_certification_expiry='2026-11-13' WHERE user_id='medic'",
  ).run();
  failure = "E_EMAIL_SENDING_NOT_READY";
  await run(); // Renewal has its own warning cycle.
  failure = undefined;
  bindings.AUTH_BASE_URL = "https://changed.example.org";
  await run(false, now + 3_600_000);
  assert.equal(calls(), 3);
  // The retry sends the frozen original payload, origin included.
  assert.deepEqual(
    provider.send.mock.calls[2][0],
    provider.send.mock.calls[1][0],
  );
  assert.equal(
    await env.DB.prepare(
      "SELECT count(*) AS count FROM medic_certification_notification WHERE status='sent'",
    ).first("count"),
    2,
  );
  assert.equal(
    await env.DB.prepare(
      "SELECT count(*) AS count FROM medic_certification_notification WHERE delivery_payload IS NOT NULL",
    ).first("count"),
    0,
  );

  await env.DB.prepare(
    "UPDATE profile SET medical_certification_expiry='2026-11-12' WHERE user_id='medic'",
  ).run();
  failure = "E_INTERNAL_SERVER_ERROR";
  await run();
  failure = undefined;
  await run(false, now + 3_600_000);
  await run(true, now + 24 * 3_600_000);
  assert.equal(calls(), 4); // Never resend a request that may have been accepted.
  assert.equal(
    await env.DB.prepare(
      "SELECT status FROM medic_certification_notification WHERE expiry='2026-11-12'",
    ).first("status"),
    "expired",
  );

  await env.DB.prepare(
    "UPDATE profile SET medical_certification_expiry='2026-11-11' WHERE user_id='medic'",
  ).run();
  await queueMedicCertificationNotifications(env.DB, now);
  await env.DB.prepare(
    "UPDATE volunteer_status SET active=0 WHERE user_id='medic'",
  ).run();
  await run(false);
  assert.equal(calls(), 4);
  assert.equal(
    await env.DB.prepare(
      "SELECT status FROM medic_certification_notification WHERE expiry='2026-11-11'",
    ).first("status"),
    "cancelled",
  );
  await processMedicCertificationNotifications(
    { ...bindings, APP_ENV: "local" },
    true,
    provider,
    now,
  );
  await processMedicCertificationNotifications(
    { ...bindings, APP_ENV: "preview" },
    true,
    provider,
    now,
  );
  assert.equal(calls(), 4);
});

test("organizers can name a patrol or series and reset a single title", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("title-volunteer", "volunteer");
  const fields = {
    meetingPoint: "Community centre",
    meetingPointUrl: "",
    spots: 12,
    open: true,
    hidden: false,
  };
  const startsAt = new Date(Date.now() + 3 * 86400000).toISOString();
  const input = { ...fields, startsAt, title: "  Warm clothing drive  " };
  await assert.rejects(saveEvent(env.DB, volunteer, input));
  await assert.rejects(
    saveEvent(env.DB, organizer, { ...input, title: "x".repeat(101) }),
  );
  await saveEvent(env.DB, organizer, input);
  const [row] = await listEvents(env.DB, volunteer, undefined, "volunteer");
  assert.equal(row.title, "Warm clothing drive");
  await saveEvent(
    env.DB,
    organizer,
    { ...input, title: " " },
    row.id,
    row.updatedAt,
  );
  assert.equal((await findEvent(env.DB, row.id))?.title, "");
  await savePatrolSeries(env.DB, organizer, {
    ...fields,
    title: "Weekly patrol",
    firstDate: startsAt.slice(0, 10),
    localTime: "20:00",
    intervalWeeks: 1,
  });
  const series = (await listEvents(env.DB, organizer)).filter(
    (e) => e.seriesId,
  );
  assert.ok(
    series.length > 1 && series.every((e) => e.title === "Weekly patrol"),
  );
  const first = series[0];
  await saveEvent(
    env.DB,
    organizer,
    {
      ...fields,
      title: "One night only",
      startsAt: new Date(first.startsAt).toISOString(),
    },
    first.id,
    first.updatedAt,
  );
  assert.equal((await findEvent(env.DB, first.id))?.title, "One night only");
  assert.equal((await findEvent(env.DB, series[1].id))?.title, "Weekly patrol");
});

test("organizers can edit a running patrol and one that just ended", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const startsAt = Date.now() - 3600000;
  const endTime = vancouverInput(startsAt + 7200000).slice(11);
  const input = {
    startsAt: new Date(startsAt).toISOString(),
    meetingPoint: "Hall",
    meetingPointUrl: "",
    open: true,
    hidden: false,
    spots: 12,
    endTime,
  };
  await saveEvent(env.DB, organizer, input);
  const [event] = await listEvents(
    env.DB,
    organizer,
    undefined,
    "manage-upcoming",
  );
  await saveEvent(
    env.DB,
    organizer,
    { ...input, title: "Ongoing edit" },
    event.id,
    event.updatedAt,
  );
  const edited = await findEvent(env.DB, event.id);
  assert.equal(edited.title, "Ongoing edit");
  const clock = vi.spyOn(Date, "now").mockReturnValue(patrolEnd(edited));
  try {
    await saveEvent(
      env.DB,
      organizer,
      { ...input, title: "Ended edit" },
      event.id,
      edited.updatedAt,
    );
    assert.equal((await findEvent(env.DB, event.id)).title, "Ended edit");
  } finally {
    clock.mockRestore();
  }
});

test("patrol stays current through its last minute, then moves to history", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("patrol-tester", "volunteer");
  const startsAt = Date.now() + 86400000;
  const endTime = vancouverInput(startsAt + 7200000).slice(11);
  const input = {
    startsAt: new Date(startsAt).toISOString(),
    meetingPoint: "Hall",
    meetingPointUrl: "",
    open: true,
    hidden: false,
    spots: 12,
    endTime,
  };
  await assert.rejects(
    saveEvent(env.DB, organizer, { ...input, endTime: "25:00" }),
  );
  await saveEvent(env.DB, organizer, input);
  const endsAt = patrolEnd({ startsAt, endTime });
  const clock = vi.spyOn(Date, "now");
  try {
    for (const now of [startsAt - 1, startsAt, endsAt - 1, endsAt]) {
      clock.mockReturnValue(now);
      const current = Number(now < endsAt);
      for (const [actor, upcoming, past] of [
        [organizer, "manage-upcoming", "manage-past"],
        [volunteer, "volunteer", "past"],
      ] as const) {
        assert.equal(
          (await listEvents(env.DB, actor, undefined, upcoming)).length,
          current,
        );
        assert.equal(
          (await listEvents(env.DB, actor, undefined, past)).length,
          1 - current,
        );
      }
      assert.equal((await listUpcomingPublicEvents(env.DB)).length, current);
    }
  } finally {
    clock.mockRestore();
  }
});

test("volunteers see who is registered until a patrol ends, single or recurring", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("patrol-tester", "volunteer");
  const startsAt = Date.now() + 3 * 86_400_000;
  const fields = {
    endTime: vancouverInput(startsAt + 7_200_000).slice(11),
    meetingPoint: "Hall",
    meetingPointUrl: "",
    open: true,
    hidden: false,
    spots: 12,
  };
  await saveEvent(env.DB, organizer, {
    ...fields,
    startsAt: new Date(startsAt).toISOString(),
  });
  await savePatrolSeries(env.DB, organizer, {
    ...fields,
    firstDate: vancouverInput(startsAt).slice(0, 10),
    localTime: vancouverInput(startsAt).slice(11),
    intervalWeeks: 1,
  });
  const events = (await listEvents(env.DB, organizer)).filter(
    (event) => event.startsAt <= startsAt,
  );
  assert.equal(events.length, 2);
  for (const event of events)
    await changeSignup(env.DB, organizer, event.id, "join");
  const ids = events.map((event) => event.id);
  const listed = async () =>
    (await listPublicRosters(env.DB, volunteer, ids)).people.length;
  const clock = vi.spyOn(Date, "now");
  try {
    for (const [now, expected] of [
      [startsAt - 3_600_000, 2],
      [startsAt + 3_600_000, 2],
      [patrolEnd(events[0]) - 1, 2],
      [patrolEnd(events[0]), 0],
    ]) {
      clock.mockReturnValue(now);
      assert.equal(await listed(), expected);
    }
    clock.mockReturnValue(startsAt + 3_600_000);
    await env.DB.prepare("UPDATE event SET hidden=1").run();
    assert.equal(await listed(), 0);
  } finally {
    clock.mockRestore();
  }
});

test("volunteers can register and unregister until the deadline, organizers until the end", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("patrol-tester", "volunteer");
  const start = async (minutesAgo: number, endsInMinutes: number) => {
    const startsAt = Date.now() - minutesAgo * 60_000;
    const meetingPoint = crypto.randomUUID();
    await saveEvent(env.DB, organizer, {
      startsAt: new Date(startsAt).toISOString(),
      endTime: vancouverInput(Date.now() + endsInMinutes * 60_000).slice(11),
      meetingPoint,
      meetingPointUrl: "",
      open: true,
      hidden: false,
      spots: 12,
    });
    return (
      await listEvents(env.DB, organizer, undefined, "manage-upcoming")
    ).find((event) => event.meetingPoint === meetingPoint)!;
  };
  const change = async (
    actor: typeof volunteer,
    id: string,
    allowed: boolean,
  ) => {
    for (const action of ["join", "cancel"] as const) {
      const attempt = changeSignup(env.DB, actor, id, action);
      if (allowed) await attempt;
      else await assert.rejects(attempt, statusError(409));
    }
  };
  const addedBy = async (id: string) =>
    await env.DB.prepare(
      "SELECT added_by FROM signup WHERE event_id=? AND status='confirmed'",
    )
      .bind(id)
      .first("added_by");

  const early = await start(20, 60);
  await change(volunteer, early.id, true);
  await change(organizer, early.id, true);
  await changeSignup(env.DB, volunteer, early.id, "join");
  assert.equal(await addedBy(early.id), null);
  // Turning visibility off still blocks new registrations.
  await changeSignup(env.DB, volunteer, early.id, "cancel");
  await env.DB.prepare("UPDATE event SET hidden=1 WHERE id=?")
    .bind(early.id)
    .run();
  await assert.rejects(changeSignup(env.DB, volunteer, early.id, "join"));

  const late = await start(40, 60);
  await change(volunteer, late.id, false);
  await change(organizer, late.id, true);
  await changeSignup(env.DB, organizer, late.id, "join");
  assert.equal(await addedBy(late.id), organizer.id);
  // The database refuses a late volunteer registration on its own too.
  await assert.rejects(
    env.DB.prepare(
      "INSERT INTO signup (id,event_id,user_id,created_at,updated_at) VALUES ('late',?,?,0,0)",
    )
      .bind(late.id, volunteer.id)
      .run(),
    /signup_not_eligible/,
  );

  // A patrol shorter than the deadline closes for everyone at its end.
  const short = await start(20, 2);
  await change(volunteer, short.id, true);
  const clock = vi.spyOn(Date, "now").mockReturnValue(patrolEnd(short));
  try {
    await change(volunteer, short.id, false);
    await change(organizer, short.id, false);
    // Organizers still edit the volunteer list itself afterwards, themselves included.
    for (const { id } of [volunteer, organizer]) {
      await addEventVolunteers(env.DB, organizer, short.id, [{ userId: id }]);
      const [person] = await listRosters(env.DB, organizer, [short.id]);
      assert.equal(person.userId, id);
      await manageSignup(env.DB, organizer, person.id, undefined, "");
    }
  } finally {
    clock.mockRestore();
  }
});

test("patrols and series saved without an end time end at 11:30 p.m.", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const fields = {
    meetingPoint: "Hall",
    meetingPointUrl: "",
    open: true,
    hidden: false,
    spots: 12,
  };
  const startsAt = new Date(Date.now() + 3 * 86400000).toISOString();
  await saveEvent(env.DB, organizer, { ...fields, startsAt });
  await savePatrolSeries(env.DB, organizer, {
    ...fields,
    firstDate: startsAt.slice(0, 10),
    localTime: "20:00",
    intervalWeeks: 1,
  });
  const events = await listEvents(env.DB, organizer);
  assert.ok(events.length > 2);
  assert.ok(events.every((event) => event.endTime === "23:30"));
});

test("each organizer reads only the displayed changes for the selected patrol", async () => {
  const organizer = await manualRosterActor("manual-organizer", "organizer");
  const other = await manualRosterActor("second-organizer", "organizer");
  const volunteer = await manualRosterActor("roster-volunteer", "volunteer");
  for (const [id, days] of [
    ["next", 1],
    ["later", 2],
  ] as const) {
    await env.DB.prepare(
      `INSERT INTO event (id,type,starts_at,meeting_point,spots,created_by,created_at,updated_at)
    VALUES (?,'patrol',?,'Point',8,?,0,0)`,
    )
      .bind(id, Date.now() + days * 86400000, organizer.id)
      .run();
  }
  const later = await changeSignup(env.DB, volunteer, "later", "join");
  const get = (id: string) => patrolActivity(env.DB, organizer, [id]);
  assert.deepEqual(await get("next"), []);
  await assert.rejects(patrolActivity(env.DB, volunteer, ["later"]), {
    status: 403,
  });
  await assert.rejects(
    readPatrolChanges(env.DB, volunteer, "later", [later.operation]),
    { status: 403 },
  );
  const join = await changeSignup(env.DB, volunteer, "next", "join");
  const displayed = await get("next");
  assert.deepEqual(
    displayed.map((c) => c.action),
    ["signup_joined"],
  );
  const cancel = await changeSignup(env.DB, volunteer, "next", "cancel");
  await readPatrolChanges(env.DB, organizer, "next", [
    join.operation,
    later.operation,
  ]);
  assert.deepEqual(
    (await get("next")).map((c) => c.id),
    [cancel.operation],
  );
  assert.deepEqual(
    (await get("later")).map((c) => c.id),
    [later.operation],
  );
  assert.equal((await patrolActivity(env.DB, other, ["next"])).length, 2);
  const log = await listAuditLog(
    env.DB,
    organizer,
    undefined,
    undefined,
    cancel.operation,
  );
  assert.deepEqual(
    log.entries.map((row) => row.id),
    [cancel.operation],
  );
  await readPatrolChanges(env.DB, organizer, "next", [cancel.operation]);
  assert.deepEqual(await get("next"), []);
});

test("kit counts take the start and what is left, protect corrections and stay with organizers", async () => {
  const actor = await manualRosterActor("manual-organizer", "organizer");
  const volunteer = await manualRosterActor("kit-volunteer", "volunteer");
  const id = "kit-patrol";
  const hour = 3600000;
  const none = { kitsStart: null, kitsLeft: null };
  const counts = (
    kitsStart: number | null,
    kitsLeft: number | null = null,
  ) => ({
    kitsStart,
    kitsLeft,
  });
  const moveTo = (startsAt: number) =>
    env.DB.prepare("UPDATE event SET starts_at=? WHERE id=?")
      .bind(startsAt, id)
      .run();
  const read = async () => {
    const rows = [
      ...(await listEvents(env.DB, actor, undefined, "manage-upcoming")),
      ...(await listEvents(env.DB, actor, undefined, "manage-past")),
    ];
    const row = rows.find((event) => event.id === id)!;
    return counts(row.kitsStart ?? null, row.kitsLeft);
  };
  await env.DB.prepare(
    "INSERT INTO event(id,type,starts_at,meeting_point,spots,created_by,created_at,updated_at) VALUES(?,'patrol',?,'Point',8,?,0,0)",
  )
    .bind(id, Date.now() + 24 * hour, actor.id)
    .run();

  // Too early, then packing on the day: the start count only.
  await assert.rejects(recordKits(env.DB, actor, id, counts(20), none), {
    status: 409,
  });
  await moveTo(Date.now() + 2 * hour);
  await assert.rejects(recordKits(env.DB, volunteer, id, counts(20), none), {
    status: 403,
  });
  await recordKits(env.DB, actor, id, counts(20), none);
  assert.deepEqual(await read(), counts(20));

  // After the patrol.
  await moveTo(Date.now() - 48 * hour);
  for (const invalid of [counts(20, 21), counts(null, 5)])
    await assert.rejects(recordKits(env.DB, actor, id, invalid, counts(20)), {
      status: 400,
    });
  await recordKits(env.DB, actor, id, counts(20, 20), counts(20));
  assert.deepEqual(await read(), counts(20, 20));
  await assert.rejects(
    recordKits(env.DB, actor, id, counts(20, 7), counts(20)),
    { status: 409 },
  );
  await recordKits(env.DB, actor, id, counts(22, 14), counts(20, 20));
  await recordKits(env.DB, actor, id, counts(22, 14), counts(22, 14));
  const audit = await env.DB.prepare(
    "SELECT changed_fields FROM event_audit WHERE event_id=? AND action='kits_recorded' ORDER BY rowid",
  )
    .bind(id)
    .all<{ changed_fields: string }>();
  assert.deepEqual(
    audit.results.map((row) => JSON.parse(row.changed_fields)),
    [["kitsStart"], ["kitsLeft"], ["kitsStart", "kitsLeft"]],
  );
  const seen = (await listEvents(env.DB, volunteer, undefined, "past")).find(
    (row) => row.id === id,
  )!;
  assert.equal(seen.kitsStart, null);
  assert.equal(seen.kitsLeft, null);

  // A count put on the wrong patrol can be taken off again.
  await recordKits(env.DB, actor, id, none, counts(22, 14));
  assert.deepEqual(await read(), none);
});
