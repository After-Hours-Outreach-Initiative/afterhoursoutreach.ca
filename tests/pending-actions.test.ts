import assert from "node:assert/strict";
import { beforeEach, test, vi } from "vitest";
import { env } from "cloudflare:workers";
import type { AuthBindings } from "../src/server/auth";
import type { Actor } from "../src/server/db/access";
import {
  addEventVolunteers,
  addManualSignup,
  ensurePatrolOccurrences,
  savePatrolSeries,
} from "../src/server/db/events";
import { eventActionSchema } from "../src/server/events/actions";
import { RequestError } from "../src/server/http";
import { organizerActionSchema } from "../src/server/organizer-actions";
import {
  assertUnlocked,
  listPendingActions,
  runDuePendingActions,
  runPendingAction,
  schedulePendingAction,
  undoPendingAction,
} from "../src/server/pending-actions";

const bindings = env as unknown as AuthBindings;

// Accept every email batch without reaching the provider.
beforeEach(() => {
  vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) =>
    Response.json({
      data: (JSON.parse(String(init?.body)) as unknown[]).map((_, index) => ({
        id: `email-${index}`,
      })),
    }),
  );
  return () => vi.restoreAllMocks();
});
const statusError = (status: number) => (error: unknown) =>
  error instanceof RequestError && error.status === status;
const startsAt = Date.now() + 86_400_000;

async function organizer(id = "pending-organizer"): Promise<Actor> {
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO user (id, name, email, email_verified, role, created_at, updated_at) VALUES (?, ?, ?, 1, 'organizer', 0, 0)",
    ).bind(id, id, `${id}@example.org`),
    env.DB.prepare(
      "INSERT INTO session (id, user_id, token, expires_at, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)",
    ).bind(`${id}-session`, id, `${id}-token`, Date.now() + 3_600_000),
    env.DB.prepare(
      `INSERT INTO profile (user_id,preferred_name,phone,birth_date,emergency_contact_name,
      emergency_contact_phone,emergency_contact_relationship,heard_about_us,motivation,teams,
      medical_certification,training_experience,registered_at,naloxone_completed_at,updated_at)
      VALUES (?,?,'555','2000-01-01','Contact','555','Friend','Friend','Help','[]','None','None',0,0,0)`,
    ).bind(id, id),
    env.DB.prepare(
      `INSERT INTO volunteer_status (user_id,registration_approved,patrol_approved,approved_by,approved_at,updated_at)
      VALUES (?,1,1,?,0,0)`,
    ).bind(id, id),
  ]);
  return {
    id,
    name: id,
    role: "organizer",
    sessionId: `${id}-session`,
    twoFactorEnabled: false,
    twoFactorVerified: false,
    applicationSubmitted: true,
    applicationComplete: true,
    naloxoneCompleted: true,
    active: true,
    applicationApproved: true,
    patrolApproved: true,
  };
}

async function patrol(actor: Actor, id: string, spots: number, booked: number) {
  await env.DB.prepare(
    `INSERT INTO event (id,type,includes_orientation,starts_at,meeting_point,spots,
    min_medic_spots,min_new_volunteer_spots,max_new_volunteers,created_by,created_at,updated_at)
    VALUES (?,'patrol',0,?,'Point',?,0,0,2,?,0,0)`,
  )
    .bind(id, startsAt, spots, actor.id)
    .run();
  // One account registration, so the change emails someone.
  if (booked)
    await env.DB.prepare(
      `INSERT INTO signup (id, event_id, user_id, added_by, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, 'confirmed', 0, 0)`,
    )
      .bind(`${id}-account`, id, actor.id, actor.id)
      .run();
  for (let index = 1; index < booked; index++)
    await addManualSignup(env.DB, actor, id, {
      name: `Person ${index}`,
      medic: false,
      newVolunteer: false,
    });
}

// Moving the meeting point is emailed, so the change waits.
const save = (
  id: string,
  spots: number,
  notify = true,
  event: { meetingPoint?: string; meetingPointUrl?: string; open?: boolean } = {
    meetingPoint: "Moved",
  },
) =>
  eventActionSchema.parse({
    action: "save",
    id,
    version: 0,
    event: {
      includesOrientation: false,
      startsAt: new Date(startsAt).toISOString(),
      meetingPoint: "Point",
      meetingPointUrl: "",
      spots,
      open: true,
      hidden: !(event.open ?? true),
      ...event,
    },
    notify,
  });
const count = (sql: string, ...values: unknown[]) =>
  env.DB.prepare(sql)
    .bind(...values)
    .first<number>("n");

test("a waiting capacity cut holds its limit until it runs, and locks the event", async () => {
  const actor = await organizer();
  await patrol(actor, "held", 4, 2);
  const pending = await schedulePendingAction(
    bindings,
    actor,
    "events",
    save("held", 3),
  );
  assert.ok(pending);
  assert.equal(
    pending.action.summary.startsWith(
      "Changing the meeting point and spots of the event on",
    ),
    true,
  );
  assert.equal(pending.action.verb, "Change");
  const changes = [
    { label: "Meeting point", from: "Point", to: "Moved" },
    { label: "Volunteer spots", from: "4", to: "3" },
  ];
  assert.deepEqual(pending.action.changes, changes);
  // Changes without email never wait.
  assert.equal(
    await schedulePendingAction(
      bindings,
      actor,
      "events",
      save("held", 3, false),
    ),
    null,
  );
  await addManualSignup(env.DB, actor, "held", {
    name: "Third",
    medic: false,
    newVolunteer: false,
  });
  // The event still has 4 spots, but the waiting edit leaves room for 3.
  await assert.rejects(
    addManualSignup(env.DB, actor, "held", {
      name: "Fourth",
      medic: false,
      newVolunteer: false,
    }),
    statusError(409),
  );
  const fourth = [{ name: "Fourth", medic: false, newVolunteer: false }];
  await assert.rejects(
    addEventVolunteers(env.DB, actor, "held", fourth),
    (error: unknown) =>
      error instanceof RequestError && error.details?.overLimits === true,
  );
  // An organizer can still add them, and the waiting edit then goes ahead.
  await addEventVolunteers(env.DB, actor, "held", fourth, false, true);
  await assert.rejects(
    assertUnlocked(env.DB, "events", save("held", 5, false)),
    statusError(409),
  );
  await assert.rejects(
    schedulePendingAction(bindings, actor, "events", save("held", 5)),
    statusError(409),
  );
  const [listed] = await listPendingActions(env.DB, actor);
  assert.deepEqual(
    [listed.id, listed.mine, listed.status, listed.targets, listed.changes],
    [
      pending.action.id,
      true,
      "pending",
      [{ target: "event:held", locked: true }],
      changes,
    ],
  );
  // Not due yet, so the scheduler leaves it alone.
  await runDuePendingActions(bindings);
  assert.equal(await count("SELECT spots n FROM event WHERE id='held'"), 4);
  const result = await runPendingAction(bindings, pending.action.id, actor);
  assert.equal(result?.status, "done");
  assert.equal(await count("SELECT spots n FROM event WHERE id='held'"), 3);
  assert.equal(await count("SELECT count(*) n FROM event_capacity_hold"), 0);
  assert.equal(await count("SELECT count(*) n FROM pending_action_target"), 0);
  assert.equal(
    await runPendingAction(bindings, pending.action.id, actor),
    null,
  );
  await assertUnlocked(env.DB, "events", save("held", 5, false));
});

test("a capacity cut below the current roster waits and saves, keeping everyone", async () => {
  const actor = await organizer();
  await patrol(actor, "full", 4, 3);
  const pending = await schedulePendingAction(
    bindings,
    actor,
    "events",
    save("full", 2),
  );
  assert.ok(pending);
  const result = await runPendingAction(bindings, pending.action.id, actor);
  assert.equal(result?.status, "done");
  assert.equal(await count("SELECT spots n FROM event WHERE id='full'"), 2);
  assert.equal(
    await count(
      "SELECT count(*) n FROM signup WHERE event_id='full' AND status='confirmed'",
    ),
    3,
  );
});

test("an emailed addition over the places asks first, then waits for undo", async () => {
  const actor = await organizer();
  await patrol(actor, "emailed", 1, 0);
  const add = (overLimits: boolean) =>
    schedulePendingAction(
      bindings,
      actor,
      "events",
      eventActionSchema.parse({
        action: "add-volunteers",
        id: "emailed",
        volunteers: [
          { userId: actor.id },
          { name: "Second", medic: false, newVolunteer: false },
        ],
        notify: true,
        overLimits,
      }),
    );
  await assert.rejects(
    add(false),
    (error: unknown) =>
      error instanceof RequestError &&
      error.status === 409 &&
      error.details?.overLimits === true,
  );
  assert.equal(await count("SELECT count(*) n FROM pending_action"), 0);
  const pending = await add(true);
  assert.ok(pending);
  const result = await runPendingAction(bindings, pending.action.id, actor);
  assert.equal(result?.status, "done");
  assert.equal(
    await count("SELECT count(*) n FROM signup WHERE event_id='emailed'"),
    2,
  );
});

test("undo releases the hold and the lock, and cannot be repeated", async () => {
  const actor = await organizer();
  await patrol(actor, "undone", 4, 1);
  const pending = await schedulePendingAction(
    bindings,
    actor,
    "events",
    eventActionSchema.parse({
      action: "cancel-event",
      id: "undone",
      version: 0,
      reason: "",
      notify: true,
    }),
  );
  assert.ok(pending);
  assert.equal(pending.action.verb, "Cancel event");
  await undoPendingAction(env.DB, actor, pending.action.id);
  await assert.rejects(
    undoPendingAction(env.DB, actor, pending.action.id),
    statusError(409),
  );
  assert.equal(
    await count("SELECT cancelled_at IS NULL n FROM event WHERE id='undone'"),
    1,
  );
  assert.equal(await count("SELECT count(*) n FROM pending_action_target"), 0);
  assert.deepEqual(await listPendingActions(env.DB, actor), []);
});

test("cancelling or deleting an event waits even when it emails nobody", async () => {
  const actor = await organizer();
  await patrol(actor, "quiet", 4, 0);
  // An edit that emails nobody is made at once.
  assert.equal(
    await schedulePendingAction(
      bindings,
      actor,
      "events",
      save("quiet", 5, false),
    ),
    null,
  );
  for (const input of [
    { action: "cancel-event", reason: "" },
    { action: "delete-event" },
  ]) {
    const action = input.action;
    const pending = await schedulePendingAction(
      bindings,
      actor,
      "events",
      eventActionSchema.parse({
        ...input,
        id: "quiet",
        version: 0,
        notify: false,
      }),
    );
    assert.ok(pending, action);
    await undoPendingAction(env.DB, actor, pending.action.id);
  }
});

test("dropping the orientation with new volunteers booked is refused before it waits", async () => {
  const actor = await organizer();
  // An account booking, so the edit would email someone and wait.
  await patrol(actor, "oriented", 8, 1);
  await env.DB.prepare(
    "UPDATE event SET includes_orientation = 1 WHERE id = 'oriented'",
  ).run();
  await addManualSignup(env.DB, actor, "oriented", {
    name: "New person",
    medic: false,
    newVolunteer: true,
  });
  const version = (await env.DB.prepare(
    "SELECT updated_at AS v FROM event WHERE id = 'oriented'",
  ).first<number>("v"))!;
  const input = save("oriented", 8);
  if (input.action === "save") input.version = version;
  await assert.rejects(
    schedulePendingAction(bindings, actor, "events", input),
    (error: unknown) =>
      error instanceof RequestError &&
      error.status === 409 &&
      error.message.startsWith("New volunteers are registered"),
  );
  assert.equal(await count("SELECT count(*) n FROM pending_action"), 0);
  // Editing selected events the same way is refused just as early.
  await assert.rejects(
    schedulePendingAction(
      bindings,
      actor,
      "events",
      eventActionSchema.parse({
        action: "bulk-save",
        selection: [{ id: "oriented", version }],
        changes: { includesOrientation: false },
        notify: true,
      }),
    ),
    (error: unknown) =>
      error instanceof RequestError &&
      error.status === 409 &&
      error.message.startsWith("New volunteers are registered"),
  );
  assert.equal(await count("SELECT count(*) n FROM pending_action"), 0);
});

test("only the author can undo a waiting change or make it early", async () => {
  const actor = await organizer();
  const other = await organizer("pending-watcher");
  await patrol(actor, "watched", 4, 1);
  const pending = await schedulePendingAction(
    bindings,
    actor,
    "events",
    save("watched", 3),
  );
  assert.ok(pending);
  const [listed] = await listPendingActions(env.DB, other);
  assert.equal(listed.mine, false);
  await assert.rejects(
    undoPendingAction(env.DB, other, pending.action.id),
    statusError(403),
  );
  await assert.rejects(
    runPendingAction(bindings, pending.action.id, other),
    statusError(403),
  );
  assert.equal(await count("SELECT spots n FROM event WHERE id='watched'"), 4);
  await undoPendingAction(env.DB, actor, pending.action.id);
});

test("due actions run as their author, signed out or not, and fail visibly once they lose access", async () => {
  const actor = await organizer();
  const other = await organizer("pending-other");
  const demoted = await organizer("pending-demoted");
  await patrol(actor, "due", 4, 1);
  await patrol(actor, "orphan", 4, 1);
  await patrol(actor, "lost", 4, 1);
  const due = await schedulePendingAction(
    bindings,
    actor,
    "events",
    save("due", 3),
  );
  const orphan = await schedulePendingAction(
    bindings,
    other,
    "events",
    save("orphan", 3),
  );
  const lost = await schedulePendingAction(
    bindings,
    demoted,
    "events",
    save("lost", 3),
  );
  assert.ok(due && orphan && lost);
  await env.DB.prepare("UPDATE pending_action SET run_at = 0").run();
  await env.DB.prepare("DELETE FROM session WHERE user_id = ?")
    .bind(other.id)
    .run();
  await env.DB.prepare("UPDATE user SET role = 'volunteer' WHERE id = ?")
    .bind(demoted.id)
    .run();
  await runDuePendingActions(bindings);
  assert.equal(await count("SELECT spots n FROM event WHERE id='due'"), 3);
  assert.equal(await count("SELECT spots n FROM event WHERE id='orphan'"), 3);
  assert.equal(await count("SELECT spots n FROM event WHERE id='lost'"), 4);
  // The session made for the signed-out run is gone again.
  assert.equal(
    await count("SELECT count(*) n FROM session WHERE user_id = ?", other.id),
    0,
  );
  assert.equal(
    await env.DB.prepare("SELECT status FROM pending_action WHERE id = ?")
      .bind(lost.action.id)
      .first("status"),
    "failed",
  );
  // The failure is shown to its author until dismissed, not to others.
  assert.deepEqual(await listPendingActions(env.DB, actor), []);
});

test("the timer ends before the event starts, is skipped when too soon, and cancelling always gets a minute", async () => {
  const actor = await organizer();
  const soon = Date.now() + 20 * 60_000;
  await patrol(actor, "soon", 4, 1);
  await patrol(actor, "now", 4, 1);
  await env.DB.batch([
    env.DB.prepare("UPDATE event SET starts_at = ? WHERE id = 'soon'").bind(
      soon,
    ),
    env.DB.prepare("UPDATE event SET starts_at = ? WHERE id = 'now'").bind(
      Date.now() + 10 * 60_000,
    ),
  ]);
  const cancel = (id: string) =>
    eventActionSchema.parse({
      action: "cancel-event",
      id,
      version: 0,
      reason: "",
      notify: true,
    });
  const pending = await schedulePendingAction(
    bindings,
    actor,
    "events",
    cancel("soon"),
  );
  assert.ok(pending);
  assert.ok(Math.abs(pending.action.runAt - (soon - 15 * 60_000)) < 1_000);
  // Too close for the usual wait: an edit is made at once, but cancelling
  // still gets a minute to undo.
  assert.equal(
    await schedulePendingAction(bindings, actor, "events", save("now", 5)),
    null,
  );
  const close = await schedulePendingAction(
    bindings,
    actor,
    "events",
    cancel("now"),
  );
  assert.ok(close);
  assert.ok(Math.abs(close.action.runAt - Date.now() - 60_000) < 1_000);
});

test("moving a series' last date before its upcoming dates waits even when it emails nobody", async () => {
  const actor = await organizer();
  const day = (offset: number) =>
    new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const series = {
    firstDate: day(2),
    localTime: "18:00",
    intervalWeeks: 1,
    endDate: null,
    meetingPoint: "Point",
    meetingPointUrl: "",
    spots: 8,
    open: true,
    hidden: false,
    includesOrientation: false,
  };
  const { id } = await savePatrolSeries(env.DB, actor, series);
  await ensurePatrolOccurrences(env.DB, id);
  const version = (await env.DB.prepare(
    "SELECT updated_at AS v FROM patrol_series WHERE id = ?",
  )
    .bind(id)
    .first<number>("v"))!;
  const shorten = (endDate: string) =>
    eventActionSchema.parse({
      action: "save-series",
      id,
      version,
      series: { ...series, endDate },
      notify: false,
    });
  // An end date after every generated date drops nothing, so it is made at once.
  assert.equal(
    await schedulePendingAction(bindings, actor, "events", shorten(day(400))),
    null,
  );
  const pending = await schedulePendingAction(
    bindings,
    actor,
    "events",
    shorten(day(3)),
  );
  assert.ok(pending);
  await undoPendingAction(env.DB, actor, pending.action.id);
});

test("a refused change names the waiting change that blocks it", async () => {
  const actor = await organizer();
  await patrol(actor, "blocked", 4, 1);
  const pending = await schedulePendingAction(
    bindings,
    actor,
    "events",
    save("blocked", 3),
  );
  assert.ok(pending);
  await assert.rejects(
    assertUnlocked(env.DB, "events", save("blocked", 5, false)),
    (error) =>
      error instanceof RequestError &&
      error.details?.pendingActionId === pending.action.id,
  );
});

test("changes that would email nobody are made straight away", async () => {
  const actor = await organizer();
  await patrol(actor, "unbooked", 4, 0);
  await addManualSignup(env.DB, actor, "unbooked", {
    name: "Name only",
    medic: false,
    newVolunteer: false,
  });
  assert.equal(
    await schedulePendingAction(bindings, actor, "events", save("unbooked", 3)),
    null,
  );
});

test("edits volunteers are not emailed about are made straight away", async () => {
  const actor = await organizer();
  await patrol(actor, "quiet", 4, 1);
  for (const event of [
    {},
    { meetingPointUrl: "https://maps.example/point" },
    { open: false },
  ])
    assert.equal(
      await schedulePendingAction(
        bindings,
        actor,
        "events",
        save("quiet", 3, true, event),
      ),
      null,
    );
  assert.equal(
    await schedulePendingAction(
      bindings,
      actor,
      "events",
      eventActionSchema.parse({
        action: "bulk-save",
        selection: [{ id: "quiet", version: 0 }],
        changes: { spots: 3, unregisterMinutes: 60 },
        notify: true,
      }),
    ),
    null,
  );
});

test("organizer additions wait for undo and email only newly booked accounts", async () => {
  const actor = await organizer();
  const volunteer = await organizer("new-account");
  await patrol(actor, "roster", 6, 1);
  const manual = { name: "Walk-in", medic: false, newVolunteer: false };
  const data = {
    action: "add-volunteers",
    id: "roster",
    volunteers: [manual, { userId: volunteer.id }],
    notify: true,
  };
  const schedule = (input: unknown) =>
    schedulePendingAction(
      bindings,
      actor,
      "events",
      eventActionSchema.parse(input),
    );
  assert.equal(await schedule({ ...data, notify: false }), null);
  assert.equal(await schedule({ ...data, volunteers: [manual] }), null);
  const first = await schedule(data);
  assert.ok(first);
  await undoPendingAction(env.DB, actor, first.action.id);
  assert.equal(await count("SELECT count(*) n FROM signup"), 1);
  assert.equal(await count("SELECT count(*) n FROM event_notification"), 0);
  const second = await schedule(data);
  assert.ok(second);
  const result = await runPendingAction(bindings, second.action.id, actor);
  assert.equal(result?.status, "done");
  assert.equal(await count("SELECT count(*) n FROM signup"), 3);
  assert.equal(await count("SELECT count(*) n FROM event_notification"), 1);
  const notice = await env.DB.prepare(
    "SELECT user_id,body FROM event_notification",
  ).first<{ user_id: string; body: string }>();
  assert.equal(notice?.user_id, volunteer.id);
  assert.match(notice!.body, /An organizer registered you/);
  assert.match(notice!.body, /Meeting point: Point/);
  await assert.rejects(
    addEventVolunteers(env.DB, actor, "roster", data.volunteers, true),
    statusError(409),
  );
  assert.equal(await count("SELECT count(*) n FROM event_notification"), 1);
  await patrol(actor, "history", 4, 0);
  await env.DB.prepare("UPDATE event SET starts_at=0 WHERE id='history'").run();
  assert.equal(await schedule({ ...data, id: "history" }), null);
  await addEventVolunteers(env.DB, actor, "history", data.volunteers, true);
  assert.equal(await count("SELECT count(*) n FROM event_notification"), 1);
});

test("an approval keeps its welcome message until it runs, and a second approval with one is out of date", async () => {
  const actor = await organizer();
  await organizer("applicant");
  await env.DB.prepare(
    "UPDATE volunteer_status SET registration_approved = 0, patrol_approved = 0, approved_by = NULL, approved_at = NULL WHERE user_id = 'applicant'",
  ).run();
  await env.DB.prepare(
    "UPDATE user SET role = 'volunteer' WHERE id = 'applicant'",
  ).run();
  const approval = organizerActionSchema.parse({
    action: "status",
    userId: "applicant",
    version: 0,
    active: true,
    applicationApproved: true,
    patrolApproved: false,
    notify: true,
    approvalMessage: "Welcome aboard!",
  });
  const pending = await schedulePendingAction(
    bindings,
    actor,
    "organizer",
    approval,
  );
  assert.ok(pending);
  assert.ok(!JSON.stringify(pending).includes("Welcome aboard!"));
  await runPendingAction(bindings, pending.action.id, actor);
  assert.equal(
    await count(
      "SELECT count(*) AS n FROM event_notification WHERE user_id = 'applicant' AND body LIKE '%Welcome aboard!%'",
    ),
    1,
  );
  await assert.rejects(
    schedulePendingAction(bindings, actor, "organizer", approval),
    statusError(409),
  );
});

test("a waiting addition is refused at once when it cannot fit, and blocks no other change", async () => {
  const actor = await organizer();
  const volunteer = await organizer("waiting-account");
  const other = await organizer("other-account");
  await patrol(actor, "roster", 3, 1);
  const manual = { name: "Walk-in", medic: false, newVolunteer: false };
  const add = (volunteers: unknown[]) =>
    eventActionSchema.parse({
      action: "add-volunteers",
      id: "roster",
      volunteers,
      notify: true,
    });
  const schedule = (volunteers: unknown[]) =>
    schedulePendingAction(bindings, actor, "events", add(volunteers));
  // Already registered, then one more than the two free places.
  await assert.rejects(schedule([{ userId: actor.id }]), statusError(409));
  await assert.rejects(
    schedule([{ userId: volunteer.id }, manual, manual]),
    statusError(409),
  );
  const first = await schedule([{ userId: volunteer.id }]);
  assert.ok(first);
  await assertUnlocked(env.DB, "events", add([manual]));
  await assertUnlocked(env.DB, "events", save("roster", 3));
  const second = await schedule([{ userId: other.id }]);
  assert.ok(second);
  for (const { action } of [first, second])
    assert.equal(
      (await runPendingAction(bindings, action.id, actor))?.status,
      "done",
    );
  assert.equal(await count("SELECT count(*) n FROM event_notification"), 2);
});

test("a past event emails nobody, unless it moves to an upcoming date, which waits for undo", async () => {
  const actor = await organizer();
  await patrol(actor, "past", 2, 2);
  await env.DB.prepare("UPDATE event SET starts_at=? WHERE id='past'")
    .bind(startsAt - 8 * 86_400_000)
    .run();
  const edit = (start: number) => {
    const input = save("past", 2);
    assert.ok(input.action === "save");
    input.event.startsAt = new Date(start).toISOString();
    return schedulePendingAction(bindings, actor, "events", input);
  };
  assert.equal(await edit(startsAt - 9 * 86_400_000), null);
  // A roster over its places can move too.
  await addManualSignup(env.DB, actor, "past", {
    name: "Extra",
    medic: false,
    newVolunteer: false,
  });
  const pending = await edit(startsAt);
  assert.ok(pending);
  const emails = () => count("SELECT count(*) n FROM event_notification");
  assert.equal(await emails(), 0);
  await runPendingAction(bindings, pending.action.id, actor);
  assert.equal(await emails(), 1);
  assert.equal(
    await count("SELECT starts_at n FROM event WHERE id='past'"),
    startsAt,
  );
});
