---
title: Events and registrations
description: Event refresh, storage, concurrency, and recurring series.
---

Implements the [Events specification](/specification/events/). Recurring series are
covered in the [database guide](https://github.com/After-Hours-Outreach-Initiative/afterhoursoutreach.ca/blob/main/src/server/db/README.md#recurring-series).

## Refresh and authorization

The page checks `/api/v1/events/version` every five seconds, or every 60 seconds while
an application awaits approval, and refreshes the cards only when the version changes.
Checking stops while the tab is hidden or after five minutes without activity.

The API enforces the same access rules as the pages. Versions for visitors and pending
accounts reveal no event details or activity.

## Persistence and concurrency

- D1 triggers enforce eligibility and capacity across concurrent requests.
- Edits check the event's version, so a stale edit is rejected instead of overwriting
  another organizer's change.
- **Public visibility** is stored as two fields, `open` and `hidden`, which are saved
  together. An older event with either one off counts as off.
- `unregister_minutes` (0 to 10080, default 30) sets the registration deadline.
  `signupDeadline` caps it at the event's end.
- `added_by` records the organizer who registered someone, or an organizer who
  registered after the volunteers' deadline.
- Cancelled events keep their details, registrations, and audit history. Cancelled
  recurring dates are not generated again.
- API changes send no email unless the request has `notify: true`. The site sets it
  for the changes listed in the [Notifications specification](/specification/notifications/#organizer-changes).
