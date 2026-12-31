import { patrolEnd } from "./event-time";
import { kitCountsOpen } from "./kit-counts";

/** A team lead can finish records the day after, not reopen old patrols. */
const closesAfter = 24 * 60 * 60 * 1000;

/** When a patrol's team lead can take attendance, record kits and see emergency
 * contacts: from 12 hours before it starts until a day after it ends. */
export function patrolLeadOpen(
  event: { startsAt: number; endTime?: string; cancelledAt?: number | null },
  now = Date.now(),
) {
  return (
    !event.cancelledAt &&
    kitCountsOpen(event.startsAt, now) &&
    now < patrolEnd(event) + closesAfter
  );
}
