import { patrolEnd } from "./event-time";

export const defaultUnregisterMinutes = 30;
// Retain compatibility with existing saved settings and queued event edits.
export const maxUnregisterMinutes = 10_080;

export function signupDeadline(event: { startsAt: number; endTime?: string }) {
  return Math.min(
    patrolEnd(event),
    event.startsAt + defaultUnregisterMinutes * 60_000,
  );
}
