---
title: Notification delivery
description: Email transport, delivery retries, the undo timer, and scheduled medic reminders.
---

Implements the [Notifications specification](/specification/notifications/). See every
message in [Email previews](/implementation/emails/).

## Transport

`src/server/email.ts` sends through the Cloudflare Email Service `EMAIL` binding.
Notifications come from `info@afterhoursoutreach.ca`, and sign-in and email-change
messages from `accounts@afterhoursoutreach.ca`. The notice to the old address is tried
once and never blocks the change.

All mail shares one budget: 200 per UTC day and 3,000 per 32 UTC days, so any billing
month stays within the 3,000 emails included with Workers Paid.

The binding has no idempotency keys. A send that was rejected can be retried. A send
that may have been accepted (a server error, a timeout, or a lapsed lease) is final
and never sent again, to avoid duplicates.

Local development and previews send nothing. They show sign-in and email-change
messages on screen.

## Event and access notifications

- Notifications are written in the same transaction as the change, so a failed email
  leaves the change saved.
- Each email is sent on its own. A run stops after 30 seconds.
- Organizers can retry rejected emails for 23 hours after the change. For an
  unconfirmed or older one, contact the person directly instead of resending.
- Nothing retries these automatically.

## Undo timer

Changes that wait are stored in `pending_action` as validated requests. When the timer
ends, the same code replays the request as its organizer. The organizer's open page
does it on time; the minute cron and organizer page loads catch any that are overdue.

- `pending_action_target` locks the changed items, including the dates a series change
  reaches.
- `event_capacity_hold` keeps the limits of waiting edits, and triggers reject
  sign-ups that do not fit them.
- Finished actions are deleted after 30 days.

## Application review emails

Confirming Naloxone 101 queues one email for each organizer who asked for them. They
are sent at once, and the hourly cron sends any still waiting. Rejected sends retry for
23 hours from the first attempt.

## Medic certification reminders

The [cron](/implementation/system-architecture/#scheduled-work) finds certifications
once a day and sends reminders hourly, at most five per run. It runs only in
production.

- One record per person, expiry date, and message type prevents duplicates. Never
  delete these rows to retry an email.
- Rejected sends retry hourly for less than 23 hours from the first attempt.
- `expired` means an unresolved delivery, not an expired certificate. Check it by
  hand; it is never resent.
- Renewal, lost eligibility, or a changed email address cancels a waiting reminder.

Watch the `medic_certification_notifications` log and failed Cron Events. When
investigating, read only statuses and counts, not recipients or message contents.
