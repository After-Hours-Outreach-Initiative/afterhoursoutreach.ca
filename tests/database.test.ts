import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, test } from "vitest";

let db: DatabaseSync;

beforeEach(() => {
  db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  const migrations = new URL("../drizzle/", import.meta.url);
  for (const name of readdirSync(migrations)
    .filter((name) => name.endsWith(".sql"))
    .sort()) {
    db.exec(readFileSync(new URL(name, migrations), "utf8"));
  }
  for (const id of ["organizer", "alice", "bob"]) {
    db.prepare(
      "INSERT INTO user (id, name, email, role, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0)",
    ).run(
      id,
      id,
      `${id}@example.org`,
      id === "organizer" ? "organizer" : "volunteer",
    );
  }
  for (const id of ["alice", "bob"]) {
    db.prepare(
      `INSERT INTO profile (
      user_id, preferred_name, phone, birth_date, emergency_contact_name,
      emergency_contact_phone, emergency_contact_relationship, heard_about_us,
      motivation, teams, medical_certification, training_experience, registered_at, updated_at
    ) VALUES (?, ?, '555', '2000-01-01', 'Contact', '555', 'Friend', 'Friend', 'Help', '[]', 'None', 'None', 0, 0)`,
    ).run(id, id);
    db.prepare(
      "INSERT INTO volunteer_status (user_id, registration_approved, updated_at) VALUES (?, 1, 0)",
    ).run(id);
  }
  for (const id of ["patrol", "reserving"]) {
    db.prepare(
      `INSERT INTO event (id, type, starts_at, meeting_point, spots, min_new_volunteer_spots, created_by, created_at, updated_at)
      VALUES (?, 'patrol', ?, 'Meeting point', ?, ?, 'organizer', 0, 0)`,
    ).run(
      id,
      Date.now() + 86_400_000,
      id === "reserving" ? 4 : 3,
      id === "reserving" ? 2 : 0,
    );
  }
});

afterEach(() => db.close());

function approve(id: string) {
  db.prepare(
    "UPDATE volunteer_status SET patrol_approved = 1, approved_by = 'organizer', approved_at = 0 WHERE user_id = ?",
  ).run(id);
}

function signUp(id: string, eventId: string, userId: string) {
  db.prepare(
    "INSERT INTO signup (id, event_id, user_id, created_at, updated_at) VALUES (?, ?, ?, 0, 0)",
  ).run(id, eventId, userId);
}

function manualSignup(
  id: string,
  eventId: string,
  medic = false,
  newVolunteer = false,
) {
  db.prepare(
    `INSERT INTO signup (id, event_id, manual_name, manual_medic, manual_new, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 0, 0)`,
  ).run(id, eventId, id, Number(medic), Number(newVolunteer));
}

test("manual and account registrations share atomic capacity and role reservations", () => {
  db.exec("UPDATE event SET spots=6 WHERE id='reserving'");
  manualSignup("general", "reserving");
  manualSignup("new-medic", "reserving", true, true);
  signUp("alice", "reserving", "alice");
  approve("bob");
  signUp("bob", "reserving", "bob");
  assert.throws(
    () => manualSignup("extra-general", "reserving"),
    /signup_places_reserved/,
  );
  manualSignup("medic-1", "reserving", true);
  manualSignup("medic-2", "reserving", true);
  assert.throws(() => manualSignup("full", "reserving", true), /event_full/);
  db.exec("UPDATE signup SET status='cancelled' WHERE id='medic-1'");
  assert.throws(
    () => manualSignup("reserved", "reserving"),
    /signup_places_reserved/,
  );
  // Only organizers correct these badges, so they aren't held to the places.
  db.exec("UPDATE signup SET manual_medic=0 WHERE id='medic-2'");
  db.exec("UPDATE signup SET manual_medic=1 WHERE id='medic-2'");
  db.exec("UPDATE signup SET status='confirmed' WHERE id='medic-1'");
  db.exec("UPDATE event SET spots=5 WHERE id='reserving'");
  assert.throws(() => manualSignup("over", "reserving", true), /event_full/);
  assert.equal(db.prepare("SELECT count(*) n FROM user").get()?.n, 3);
});

test("manual new volunteers obey caps on insert and updates", () => {
  db.exec("UPDATE event SET spots=6,max_new_volunteers=2 WHERE id='reserving'");
  manualSignup("new", "reserving", false, true);
  manualSignup("new-medic", "reserving", true, true);
  assert.throws(
    () => manualSignup("third", "reserving", false, true),
    /new_volunteer_places_full/,
  );
  assert.throws(
    () => signUp("alice", "reserving", "alice"),
    /new_volunteer_places_full/,
  );
  // Another patrol has its own places.
  db.exec("UPDATE event SET spots=8 WHERE id='patrol'");
  manualSignup("elsewhere", "patrol", false, true);
  manualSignup("general", "reserving");
  db.exec("UPDATE signup SET manual_new=1 WHERE id='general'");
  db.exec("UPDATE signup SET manual_new=0 WHERE id='general'");
  db.exec("UPDATE signup SET status='cancelled' WHERE id='new'");
  signUp("alice", "reserving", "alice");
  assert.throws(
    () => db.exec("UPDATE signup SET status='confirmed' WHERE id='new'"),
    /new_volunteer_places_full/,
  );
});

test("manual registrations reject malformed identities and unavailable events", () => {
  db.exec("UPDATE event SET spots=10 WHERE id='reserving'");
  for (const name of [null, "", "   ", "x".repeat(201)])
    assert.throws(
      () =>
        db
          .prepare(
            "INSERT INTO signup (id,event_id,manual_name,created_at,updated_at) VALUES ('invalid','reserving',?,0,0)",
          )
          .run(name),
      /signup_attendee/,
    );
  assert.throws(
    () =>
      db.exec(
        "INSERT INTO signup (id,event_id,user_id,manual_name,created_at,updated_at) VALUES ('mixed','reserving','alice','Manual',0,0)",
      ),
    /signup_attendee/,
  );
  assert.throws(
    () =>
      db.exec(
        "INSERT INTO signup (id,event_id,manual_name,manual_medic,created_at,updated_at) VALUES ('flags','reserving','Manual',2,0,0)",
      ),
    /signup_manual_roles/,
  );
  for (const change of [
    "open=0",
    "hidden=1",
    "cancelled_at=1",
    "starts_at=0",
  ]) {
    db.exec("SAVEPOINT unavailable");
    db.exec(`UPDATE event SET ${change} WHERE id='reserving'`);
    assert.throws(
      () => manualSignup("blocked", "reserving", true),
      /signup_not_eligible/,
    );
    db.exec("ROLLBACK TO unavailable; RELEASE unavailable");
  }
});

function anotherPatrol(id = "other-patrol") {
  db.prepare(
    `INSERT INTO event (id, type, starts_at, meeting_point, spots, min_new_volunteer_spots, created_by, created_at, updated_at)
    SELECT ?, type, starts_at, meeting_point, spots, min_new_volunteer_spots, created_by, created_at, updated_at
    FROM event WHERE id = 'reserving'`,
  ).run(id);
}

test("new volunteers can book multiple patrols through inserts, reactivation, moves and reassignment", () => {
  anotherPatrol();
  signUp("first", "reserving", "alice");
  signUp("second", "other-patrol", "alice");
  db.exec("UPDATE signup SET status='cancelled' WHERE id='first'");
  db.exec("UPDATE signup SET status='confirmed' WHERE id='first'");
  db.exec("UPDATE signup SET status='cancelled' WHERE id='second'");
  db.exec("UPDATE signup SET event_id='other-patrol' WHERE id='first'");
  signUp("bob-spot", "reserving", "bob");
  db.exec("UPDATE signup SET user_id='bob' WHERE id='first'");
  assert.equal(
    db
      .prepare(
        "SELECT count(*) n FROM signup WHERE user_id='bob' AND status='confirmed'",
      )
      .get()?.n,
    2,
  );
  // Removing the cross-event limit must not admit duplicate seats at one event.
  assert.throws(
    () => signUp("duplicate", "reserving", "bob"),
    /UNIQUE constraint failed: signup/,
  );
});

test("new volunteer status changes do not limit new volunteer bookings", () => {
  // Leave room for an approved volunteer as well as reserved new volunteer places.
  db.exec("UPDATE event SET spots=5 WHERE id='reserving'");
  anotherPatrol();
  anotherPatrol("third-patrol");
  signUp("first", "reserving", "alice");
  signUp("second", "other-patrol", "alice");
  signUp("third", "third-patrol", "alice");
  approve("alice");
  db.exec(
    "UPDATE volunteer_status SET patrol_approved=0 WHERE user_id='alice'",
  );
  db.exec("UPDATE signup SET status='cancelled' WHERE id='first'");
  db.exec("UPDATE signup SET status='confirmed' WHERE id='first'");
  assert.equal(
    db.prepare("SELECT count(*) n FROM signup WHERE status='confirmed'").get()
      ?.n,
    3,
  );
  assert.equal(
    db
      .prepare(
        "SELECT patrol_approved FROM volunteer_status WHERE user_id='alice'",
      )
      .get()?.patrol_approved,
    0,
  );
  signUp("patrol", "patrol", "alice");
});

function capacityPeople(prefix: string, count: number, approved = false) {
  db.exec(`INSERT INTO event (id,type,starts_at,meeting_point,spots,created_by,created_at,updated_at)
    SELECT 'history','patrol',0,'Past patrol',8,'organizer',0,0
    WHERE NOT EXISTS(SELECT 1 FROM event WHERE id='history')`);
  return Array.from({ length: count }, (_, index) => {
    const id = `${prefix}-${index}`;
    db.prepare(
      "INSERT INTO user (id,name,email,created_at,updated_at) VALUES (?,?,?,0,0)",
    ).run(id, id, `${id}@example.org`);
    db.prepare(
      `INSERT INTO profile (user_id,preferred_name,phone,birth_date,emergency_contact_name,
      emergency_contact_phone,emergency_contact_relationship,heard_about_us,motivation,teams,
      medical_certification,training_experience,registered_at,updated_at)
      SELECT ?,preferred_name,phone,birth_date,emergency_contact_name,emergency_contact_phone,
        emergency_contact_relationship,heard_about_us,motivation,teams,medical_certification,
        training_experience,registered_at,updated_at FROM profile WHERE user_id='alice'`,
    ).run(id);
    db.prepare(
      "INSERT INTO volunteer_status (user_id,registration_approved,updated_at) VALUES (?,1,0)",
    ).run(id);
    if (approved) approve(id);
    return id;
  });
}

test("saved event limits cap new volunteers while preserving medic places", () => {
  db.exec(
    "UPDATE event SET spots=3,min_medic_spots=1,min_new_volunteer_spots=1,max_new_volunteers=1 WHERE id='reserving'",
  );
  signUp("alice-custom", "reserving", "alice");
  assert.throws(
    () => signUp("bob-custom", "reserving", "bob"),
    /new_volunteer_places_full/,
  );
  approve("bob");
  signUp("bob-approved", "reserving", "bob");
});

test("medic and new volunteer reservations are exclusive, dynamic and freed by cancellation", () => {
  db.exec("UPDATE event SET spots=6 WHERE id='reserving'");
  const medics = capacityPeople("medic", 3, true);
  const newbies = capacityPeople("new-medic", 3, false);
  const general = capacityPeople("general", 3, true);
  for (const id of [...medics, ...newbies])
    db.prepare("UPDATE profile SET teams='[\"medic\"]' WHERE user_id=?").run(
      id,
    );
  // Completed attendance does not approve these medic-team volunteers for patrols.
  for (const id of newbies.slice(0, 2)) signUp(id, "reserving", id);
  for (const id of general.slice(0, 2)) signUp(id, "reserving", id);
  for (const id of [newbies[2], general[2]])
    assert.throws(() => signUp(id, "reserving", id), /signup_places_reserved/);
  for (const id of medics.slice(0, 2)) signUp(id, "reserving", id);
  assert.throws(
    () =>
      db
        .prepare("UPDATE signup SET user_id=? WHERE id=?")
        .run(general[2], medics[0]),
    /signup_places_reserved/,
  );
  assert.equal(
    db.prepare("SELECT user_id FROM signup WHERE id=?").get(medics[0])?.user_id,
    medics[0],
  );
  db.prepare("UPDATE signup SET status='cancelled' WHERE id=?").run(medics[0]);
  assert.throws(
    () => signUp(general[2], "reserving", general[2]),
    /signup_places_reserved/,
  );
  db.prepare("UPDATE signup SET status='confirmed' WHERE id=?").run(medics[0]);
  db.prepare("UPDATE signup SET status='cancelled' WHERE id=?").run(newbies[0]);
  assert.throws(
    () => signUp(medics[2], "reserving", medics[2]),
    /signup_places_reserved/,
  );
  db.prepare("UPDATE signup SET status='confirmed' WHERE id=?").run(newbies[0]);
  // Extra medics AND extra new volunteers can share capacity beyond the reserved four.
  db.exec("UPDATE event SET spots=8 WHERE id='reserving'");
  signUp(medics[2], "reserving", medics[2]);
  signUp(newbies[2], "reserving", newbies[2]);
  assert.equal(
    db.prepare("SELECT count(*) n FROM signup WHERE status='confirmed'").get()
      ?.n,
    8,
  );
});

test("medic team alone without patrol approval cannot fill a medic reservation", () => {
  const medics = capacityPeople("medic", 2, true);
  for (const id of medics)
    db.prepare("UPDATE profile SET teams='[\"medic\"]' WHERE user_id=?").run(
      id,
    );
  signUp("alice", "reserving", "alice");
  signUp("bob", "reserving", "bob");
  db.prepare(
    "UPDATE volunteer_status SET patrol_approved=0 WHERE user_id=?",
  ).run(medics[0]);
  assert.throws(
    () => signUp(medics[0], "reserving", medics[0]),
    /signup_places_reserved/,
  );
  approve(medics[0]);
  db.prepare(
    "UPDATE volunteer_status SET registration_approved=0 WHERE user_id=?",
  ).run(medics[0]);
  assert.throws(
    () => signUp(medics[0], "reserving", medics[0]),
    /signup_not_eligible/,
  );
  db.prepare(
    "UPDATE volunteer_status SET registration_approved=1 WHERE user_id=?",
  ).run(medics[0]);
  for (const id of medics) signUp(id, "reserving", id);
});

test("minimum capacities apply to raw event, series and template inserts and edits", () => {
  for (const reserved of [0, 2]) {
    const minimum = 2 + reserved;
    for (const spots of [1, minimum - 1]) {
      assert.throws(
        () =>
          db
            .prepare(
              `INSERT INTO event
        (id,type,min_new_volunteer_spots,starts_at,meeting_point,spots,created_by,created_at,updated_at)
        VALUES ('invalid','patrol',?,0,'Point',?,'organizer',0,0)`,
            )
            .run(reserved, spots),
        /event_minimum_capacity/,
      );
      assert.throws(
        () =>
          db
            .prepare(
              `INSERT INTO patrol_series
        (id,first_date,local_time,interval_weeks,meeting_point,spots,min_new_volunteer_spots,created_by,created_at,updated_at)
        VALUES ('invalid','2030-01-01','20:30',1,'Point',?,?,'organizer',0,0)`,
            )
            .run(spots, reserved),
        /event_minimum_capacity/,
      );
    }
    db.prepare(
      `INSERT INTO patrol_series
      (id,first_date,local_time,interval_weeks,meeting_point,spots,min_new_volunteer_spots,created_by,created_at,updated_at)
      VALUES (?,'2030-01-01','20:30',1,'Point',?,?,'organizer',0,0)`,
    ).run(`series-${reserved}`, minimum, reserved);
    assert.throws(
      () =>
        db
          .prepare("UPDATE patrol_series SET spots=? WHERE id=?")
          .run(minimum - 1, `series-${reserved}`),
      /event_minimum_capacity/,
    );
    assert.throws(
      () =>
        db
          .prepare(
            `INSERT INTO patrol_series_template
      (id,series_id,effective_date,local_time,meeting_point,spots,open,hidden,min_new_volunteer_spots)
      VALUES ('invalid',?,'2030-01-01','20:30','Point',?,1,0,?)`,
          )
          .run(`series-${reserved}`, minimum - 1, reserved),
      /event_minimum_capacity/,
    );
    db.prepare(
      `INSERT INTO patrol_series_template
      (id,series_id,effective_date,local_time,meeting_point,spots,open,hidden,min_new_volunteer_spots)
      VALUES (?,?,'2030-01-01','20:30','Point',?,1,0,?)`,
    ).run(`template-${reserved}`, `series-${reserved}`, minimum, reserved);
    assert.throws(
      () =>
        db
          .prepare("UPDATE patrol_series_template SET spots=? WHERE id=?")
          .run(minimum - 1, `template-${reserved}`),
      /event_minimum_capacity/,
    );
  }
});

test("a patrol reserves two total-capacity places without requiring two bookings", () => {
  db.exec(
    "UPDATE event SET spots=8,min_new_volunteer_spots=2 WHERE id='patrol'",
  );
  const approved = capacityPeople("approved", 7, true);
  for (const id of approved.slice(0, 2))
    db.prepare("UPDATE profile SET teams='[\"medic\"]' WHERE user_id=?").run(
      id,
    );
  for (const id of approved.slice(0, 6)) signUp(id, "patrol", id);
  assert.throws(
    () => signUp(approved[6], "patrol", approved[6]),
    /signup_places_reserved/,
  );
  assert.equal(
    db.prepare("SELECT open FROM event WHERE id='patrol'").get()?.open,
    1,
  );
  assert.equal(
    db.prepare("SELECT count(*) n FROM signup WHERE status='confirmed'").get()
      ?.n,
    6,
  );
  const firstTimers = capacityPeople("new", 3);
  signUp(firstTimers[0], "patrol", firstTimers[0]);
  // One first-timer neither blocks nor cancels the patrol; the other place stays reserved.
  assert.throws(
    () => signUp(approved[6], "patrol", approved[6]),
    /signup_places_reserved/,
  );
  signUp(firstTimers[1], "patrol", firstTimers[1]);
  assert.throws(
    () => signUp(firstTimers[2], "patrol", firstTimers[2]),
    /event_full/,
  );
});

test("four first-timers maximum also guards reactivation, moves and attendee reassignment", () => {
  db.exec(
    "UPDATE event SET spots=12 WHERE id='reserving'; UPDATE event SET spots=12 WHERE id='patrol'",
  );
  const people = capacityPeople("new", 5);
  for (const id of people.slice(0, 4)) signUp(id, "reserving", id);
  assert.throws(
    () => signUp("fifth", "reserving", people[4]),
    /new_volunteer_places_full/,
  );
  db.prepare(
    "INSERT INTO signup (id,event_id,user_id,status,created_at,updated_at) VALUES ('reactivate','reserving',?,'cancelled',0,0)",
  ).run(people[4]);
  assert.throws(
    () => db.exec("UPDATE signup SET status='confirmed' WHERE id='reactivate'"),
    /new_volunteer_places_full/,
  );
  // A move from another patrol cannot bypass the new-volunteer cap.
  anotherPatrol();
  signUp("move", "other-patrol", people[4]);
  assert.throws(
    () => db.exec("UPDATE signup SET event_id='reserving' WHERE id='move'"),
    /new_volunteer_places_full/,
  );
  assert.equal(
    db.prepare("SELECT event_id FROM signup WHERE id='move'").get()?.event_id,
    "other-patrol",
  );
  const approved = capacityPeople("approved", 1, true)[0];
  signUp("swap", "reserving", approved);
  assert.throws(
    () =>
      db.prepare("UPDATE signup SET user_id=? WHERE id='swap'").run(people[4]),
    /new_volunteer_places_full/,
  );
  db.prepare("UPDATE signup SET status='cancelled' WHERE id=?").run(people[0]);
  db.exec("UPDATE signup SET status='cancelled' WHERE id='move'");
  db.exec("UPDATE signup SET status='confirmed' WHERE id='reactivate'");
});

test("application approval is required for inserts, reactivation and moves", () => {
  db.exec("UPDATE event SET spots=5 WHERE id='reserving'");
  db.exec(
    "UPDATE volunteer_status SET registration_approved=0 WHERE user_id='alice'",
  );
  approve("alice");
  for (const eventId of ["reserving", "patrol"])
    assert.throws(
      () => signUp(eventId, eventId, "alice"),
      /signup_not_eligible/,
    );
  db.exec(
    "UPDATE volunteer_status SET registration_approved=1 WHERE user_id='alice'",
  );
  signUp("spot", "reserving", "alice");
  db.exec(
    "UPDATE volunteer_status SET registration_approved=0 WHERE user_id='alice'",
  );
  assert.throws(
    () => db.exec("UPDATE signup SET event_id='patrol' WHERE id='spot'"),
    /signup_not_eligible/,
  );
  db.exec("UPDATE signup SET status='cancelled' WHERE id='spot'");
  assert.throws(
    () => db.exec("UPDATE signup SET status='confirmed' WHERE id='spot'"),
    /signup_not_eligible/,
  );
});

test("new and patrol-approved volunteers can both sign up for any patrol", () => {
  signUp("new", "patrol", "alice");
  db.exec("UPDATE event SET spots=5 WHERE id='reserving'");
  approve("bob");
  signUp("approved", "reserving", "bob");
});

test("only an organizer, or a volunteer's own first patrol, can end their new status", () => {
  assert.throws(
    () =>
      db.exec(
        "UPDATE volunteer_status SET patrol_approved = 1, approved_by = 'bob', approved_at = 0 WHERE user_id = 'alice'",
      ),
    /approval_requires_organizer/,
  );
  assert.throws(
    () =>
      db.exec(
        "UPDATE volunteer_status SET patrol_approved = 1 WHERE user_id = 'alice'",
      ),
    /approval_requires_organizer/,
  );
  db.exec(
    "UPDATE volunteer_status SET patrol_approved = 1, approved_by = 'alice', approved_at = 0 WHERE user_id = 'alice'",
  );
});

test("last spot cannot be overbooked, including by reactivation or moving", () => {
  const medics = capacityPeople("medic", 2, true);
  for (const id of medics) {
    db.prepare("UPDATE profile SET teams='[\"medic\"]' WHERE user_id=?").run(
      id,
    );
    signUp(id, "reserving", id);
  }
  const reserved = capacityPeople("reserved", 1)[0];
  signUp("reserved", "reserving", reserved);
  signUp("first", "reserving", "alice");
  assert.throws(() => signUp("second", "reserving", "bob"), /event_full/);
  db.exec("UPDATE signup SET status = 'cancelled' WHERE id = 'first'");
  signUp("second", "reserving", "bob");
  assert.throws(
    () => db.exec("UPDATE signup SET status = 'confirmed' WHERE id = 'first'"),
    /event_full/,
  );
  approve("alice");
  signUp("patrol-spot", "patrol", "alice");
  assert.throws(
    () =>
      db.exec(
        "UPDATE signup SET event_id = 'reserving' WHERE id = 'patrol-spot'",
      ),
    /event_full/,
  );
});

test("duplicate confirmed signup is rejected, cancelled signup permits a new one", () => {
  db.exec("UPDATE event SET spots = 5 WHERE id = 'reserving'");
  signUp("first", "reserving", "alice");
  assert.throws(() => signUp("duplicate", "reserving", "alice"), /UNIQUE/);
  db.exec("UPDATE signup SET status = 'cancelled' WHERE id = 'first'");
  signUp("replacement", "reserving", "alice");
});

test("inactive accounts, missing applications, closed, hidden, cancelled and started events reject signups", () => {
  db.exec("UPDATE volunteer_status SET active = 0 WHERE user_id = 'alice'");
  assert.throws(
    () => signUp("inactive", "reserving", "alice"),
    /signup_not_eligible/,
  );
  db.exec(
    "UPDATE volunteer_status SET active = 1 WHERE user_id = 'alice'; DELETE FROM profile WHERE user_id = 'alice'",
  );
  assert.throws(
    () => signUp("no-application", "reserving", "alice"),
    /signup_not_eligible/,
  );
  db.exec("UPDATE event SET open = 0 WHERE id = 'reserving'");
  assert.throws(
    () => signUp("closed", "reserving", "bob"),
    /signup_not_eligible/,
  );
  db.exec("UPDATE event SET open = 1, hidden = 1 WHERE id = 'reserving'");
  assert.throws(
    () => signUp("hidden", "reserving", "bob"),
    /signup_not_eligible/,
  );
  db.exec(
    "UPDATE event SET hidden = 0, cancelled_at = 1 WHERE id = 'reserving'",
  );
  assert.throws(
    () => signUp("cancelled", "reserving", "bob"),
    /signup_not_eligible/,
  );
  db.exec(
    "UPDATE event SET cancelled_at = NULL, starts_at = 0 WHERE id = 'reserving'",
  );
  assert.throws(
    () => signUp("past", "reserving", "bob"),
    /signup_not_eligible/,
  );
});

test("capacity can shrink below existing signups, which stay and keep it full", () => {
  db.exec("UPDATE event SET spots = 4 WHERE id = 'reserving'");
  signUp("first", "reserving", "alice");
  signUp("second", "reserving", "bob");
  db.exec(
    "UPDATE event SET min_medic_spots = 0, min_new_volunteer_spots = 0, spots = 1 WHERE id = 'reserving'",
  );
  assert.equal(
    db.prepare("SELECT count(*) n FROM signup WHERE status='confirmed'").get()
      ?.n,
    2,
  );
  assert.throws(() => manualSignup("third", "reserving"), /event_full/);
});

test("only an organizer's own addition can go over an event's places", () => {
  db.exec(
    "UPDATE event SET min_medic_spots = 0, min_new_volunteer_spots = 0, spots = 1 WHERE id = 'reserving'",
  );
  signUp("first", "reserving", "alice");
  const add = (id: string, addedBy: string | null, overLimits: number) =>
    db
      .prepare(
        `INSERT INTO signup (id, event_id, user_id, added_by, over_limits, created_at, updated_at)
      VALUES (?, 'reserving', 'bob', ?, ?, 0, 0)`,
      )
      .run(id, addedBy, overLimits);
  // The flag means nothing without the organizer who added them.
  assert.throws(() => add("self", null, 1), /event_full/);
  assert.throws(() => add("unconfirmed", "alice", 0), /event_full/);
  add("confirmed", "alice", 1);
});

test("emails are unique regardless of capitalization", () => {
  assert.throws(
    () =>
      db.exec(
        "INSERT INTO user (id, name, email, created_at, updated_at) VALUES ('duplicate', 'Duplicate', 'ALICE@example.org', 0, 0)",
      ),
    /UNIQUE/,
  );
});
