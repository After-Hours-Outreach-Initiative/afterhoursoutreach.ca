import type { EventRow } from "@/server/db/events";

/** The places nobody has taken yet, split by who can still take them. */
export function emptySpots(
  event: Pick<
    EventRow,
    | "spots"
    | "confirmed"
    | "medicConfirmed"
    | "newVolunteerConfirmed"
    | "includesOrientation"
    | "minMedicSpots"
    | "minNewVolunteerSpots"
  >,
) {
  const empty = Math.max(0, event.spots - event.confirmed);
  // Older patrols can hold more bookings than their reservations allow for.
  const medic = Math.min(
    empty,
    Math.max(0, event.minMedicSpots - event.medicConfirmed),
  );
  const newVolunteer = event.includesOrientation
    ? Math.min(
        empty - medic,
        Math.max(0, event.minNewVolunteerSpots - event.newVolunteerConfirmed),
      )
    : 0;
  return { open: empty - medic - newVolunteer, medic, newVolunteer };
}

export type EmptySpots = ReturnType<typeof emptySpots>;
