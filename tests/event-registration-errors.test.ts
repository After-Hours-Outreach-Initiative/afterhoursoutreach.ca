import assert from "node:assert/strict";
import { test } from "vitest";
import { databaseWriteError } from "../src/server/db/errors";
import { RequestError } from "../src/server/http";
import {
  eventCapacityMessage,
  newVolunteerPlacesFullMessage,
  placesReservedMessage,
} from "../src/server/db/policy";

for (const [invariant, status, message] of [
  ["new_volunteer_places_full", 409, newVolunteerPlacesFullMessage],
  ["event_minimum_capacity", 400, eventCapacityMessage],
  ["signup_places_reserved", 409, placesReservedMessage],
  [
    "signup_not_eligible",
    403,
    "This event is closed or you are not eligible to register.",
  ],
  [
    "UNIQUE constraint failed: signup.event_id, signup.user_id",
    409,
    "You are already registered for this event.",
  ],
] as const) {
  test(`${invariant} keeps its identifier and returns event registration wording`, () => {
    assert.throws(
      () => databaseWriteError(new Error(invariant)),
      (error: unknown) =>
        error instanceof RequestError &&
        error.status === status &&
        error.message === message,
    );
  });
}
