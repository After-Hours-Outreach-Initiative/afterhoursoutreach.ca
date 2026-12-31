import { RequestError } from "../http";
import {
  newVolunteerPlacesFullMessage,
  placesReservedMessage,
  eventCapacityMessage,
} from "./policy";

/** D1 can report a trigger invariant on the error or its cause. */
export function databaseErrorMessage(error: unknown): string {
  return error instanceof Error
    ? `${error.message} ${error.cause instanceof Error ? error.cause.message : ""}`
    : "";
}

/** Translate database invariants into responses without exposing SQL or values. */
export function databaseWriteError(error: unknown): never {
  if (error instanceof RequestError) throw error;
  const message = databaseErrorMessage(error);
  if (message.includes("event_full"))
    throw new RequestError(409, "This event is full.", undefined, "full");
  if (
    message.includes("event_minimum_capacity") ||
    message.includes("event_invalid_limits")
  )
    throw new RequestError(400, eventCapacityMessage);
  if (message.includes("new_volunteer_places_full"))
    throw new RequestError(
      409,
      newVolunteerPlacesFullMessage,
      undefined,
      "new_volunteers_full",
    );
  if (message.includes("signup_places_reserved"))
    throw new RequestError(409, placesReservedMessage, undefined, "held");
  if (message.includes("recurring_signup_window"))
    throw new RequestError(
      409,
      "Registration opens two months before each patrol in this series.",
    );
  if (message.includes("signup_not_eligible"))
    throw new RequestError(
      403,
      "This event is closed or you are not eligible to register.",
    );
  if (message.includes("last_organizer"))
    throw new RequestError(
      409,
      "Keep at least one active director or developer.",
    );
  if (message.includes("UNIQUE constraint failed: signup"))
    throw new RequestError(
      409,
      "You are already registered for this event.",
      undefined,
      "already_joined",
    );
  throw error;
}
