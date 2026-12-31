import { expect, test } from "vitest";
import {
  isApplicationComplete,
  isApplicationReadyForReview,
} from "../src/server/db/application-progress";

test.each([
  { submittedAt: null, naloxoneCompletedAt: null, ready: false },
  { submittedAt: null, naloxoneCompletedAt: 0, ready: false },
  { submittedAt: 0, naloxoneCompletedAt: null, ready: false },
  { submittedAt: 0, naloxoneCompletedAt: 0, ready: true },
])(
  "review readiness requires every applicant step: $submittedAt / $naloxoneCompletedAt",
  ({ ready, ...progress }) => {
    expect(isApplicationReadyForReview(progress, false)).toBe(ready);
    expect(isApplicationReadyForReview(progress, true)).toBe(ready);
    expect(
      isApplicationComplete({ ...progress, applicationApproved: false }),
    ).toBe(false);
    expect(
      isApplicationComplete({ ...progress, applicationApproved: true }),
    ).toBe(ready);
    const applicant = { ...progress, discordRequired: true };
    const unlinked = { ...applicant, discordCompletedAt: null };
    // Discord is a step only while it is required, and never for access.
    expect(isApplicationReadyForReview(unlinked, false)).toBe(ready);
    expect(isApplicationReadyForReview(unlinked, true)).toBe(false);
    expect(
      isApplicationReadyForReview(
        { ...applicant, discordCompletedAt: 0 },
        true,
      ),
    ).toBe(ready);
    expect(
      isApplicationComplete({ ...unlinked, applicationApproved: true }),
    ).toBe(ready);
  },
);
