import type { EventRow } from "@/server/db/events";

/** The places nobody has taken yet, split by who can still take them. */
export function emptySpots(
  event: Pick<
    EventRow,
    "spots" | "confirmed" | "medicConfirmed" | "minMedicSpots"
  >,
) {
  const empty = Math.max(0, event.spots - event.confirmed);
  // Older patrols can hold more bookings than their reservations allow for.
  const medic = Math.min(
    empty,
    Math.max(0, event.minMedicSpots - event.medicConfirmed),
  );
  return { open: empty - medic, medic };
}

export type EmptySpots = ReturnType<typeof emptySpots>;
