---
title: Events and registrations
description: Event refresh, visibility compatibility, concurrency, and notification boundaries.
---

Implements the [Events specification](/specification/events/).

## Refresh and authorization

The browser checks `/api/v1/events/version` every five seconds, or every 60 seconds
while awaiting application approval, and refreshes event cards only when their
scoped version changes. Approval is detected automatically and restores five-second
polling. Polling pauses in hidden tabs and checks immediately when returning to the
page. Your own saved changes still refresh immediately; filters, focus, and open
editor drafts are preserved.

Event details are protected at the API boundary as well as on rendered pages.
Anonymous and pending-account versions contain no event details or event-activity
signal.

## Visibility compatibility

The existing `open`/`hidden` API and database fields remain compatible. The
editor saves them together (`true`/`false` when on, `false`/`true` when off).
Older events with either registration closed or the event hidden are treated
as off until an organizer explicitly turns visibility on.

## Persistence and concurrency

`/volunteer` is request-rendered and lists D1 records. D1 triggers enforce the
[eligibility and capacity rules](/specification/events/) across concurrent
requests. Edits use version checks to reject stale writes rather than overwrite
another organizer's changes.

Each event, recurring series, and series template stores `unregister_minutes`
(0 to 10080, default 30). A volunteer's own cancellation succeeds only while
`starts_at + unregister_minutes` is in the future, checked in the same `UPDATE`.
The unregister button remains on started events until that time. Organizers can
register or unregister themselves until the event ends; a registration made after
the start records them in `added_by`. Organizer roster removals are unaffected.

Recurring series generate their dates two months ahead, and volunteers can
register for any of them.

Cancelled events disappear from event lists and calendars. Their details,
registration records, and audit history are retained. Organizers
can see cancellations in the audit log, including events with no registrations.
Cancelled recurring dates are not regenerated. A future cancelled date that is
still on its series' schedule stays in the organizer's list and can be restored
with its card's **Restore** button; its registrations stay cancelled. Dates
cancelled by a schedule change (`seriesSchedule` or `seriesEndDate` in the
cancellation audit) are restored automatically when a later schedule edit
includes them again.
Hiding/closing updates visibility and registration state without cancelling
existing bookings.
Access-revocation workflows cancel affected future bookings atomically.

Organizer mutations default to no email unless the API receives `notify: true`.
The prompt behavior and silent actions are defined in the
[Notifications specification](/specification/notifications/#organizer-choices).

See [Notification delivery](/implementation/notifications/) for transactional
outboxes, leases, and retry limits.
