export interface KitCounts {
  kitsStart: number | null;
  kitsLeft: number | null;
}

/** More than any patrol carries; catches slips such as an extra digit. */
export const maxKits = 999;

/** Organizers can count kits while packing, from 12 hours before a patrol. */
const opensBefore = 12 * 60 * 60 * 1000;

export function kitCountsOpen(startsAt: number, now = Date.now()) {
  return startsAt - opensBefore <= now;
}

/** Null until both counts are recorded, so a missing count never reads as zero. */
export function kitsDistributed({ kitsStart, kitsLeft }: KitCounts) {
  return kitsStart === null || kitsLeft === null ? null : kitsStart - kitsLeft;
}

export function kitCountError({ kitsStart, kitsLeft }: KitCounts) {
  if (kitsLeft === null) return "";
  if (kitsStart === null) return "Enter the kits at the start first.";
  if (kitsLeft > kitsStart)
    return "Kits left can’t be more than the kits at the start.";
  return "";
}
