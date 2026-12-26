import { patrolEnd } from "./event-time";

export const defaultUnregisterMinutes = 30;
export const maxUnregisterMinutes = 10_080;

/** Volunteers can change their own registration until this many minutes after
 * the start, organizers until the event ends. Nobody can after it ends. */
export function signupDeadline(
  event: { startsAt: number; endTime?: string; unregisterMinutes: number },
  organizer = false,
) {
  const endsAt = patrolEnd(event);
  return organizer
    ? endsAt
    : Math.min(endsAt, event.startsAt + event.unregisterMinutes * 60_000);
}
