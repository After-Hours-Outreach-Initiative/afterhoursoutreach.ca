---
title: Notifications
description: Account messages, organizer email choices, and medic certification reminders.
---

This page defines when the application sends email and how notification outcomes
affect the underlying action. Transport, outboxes, scheduling, and retries live
in [Notification delivery](/implementation/notifications/). Message examples live
in [Email previews](/implementation/emails/).

## Account messages

Send verification email for sign-in and to confirm a new account email address
before the change takes effect. The account and access rules follow the
[Accounts specification](/specification/accounts/). Message formats, verification
expiry, and retry limits belong in [Account implementation](/implementation/accounts/#authentication).

## Organizer choices

Approving, rejecting, or revoking an application, and approving or revoking
patrol approval from a volunteer profile, always email the volunteer once the
organizer confirms. Rejection and revocation require a reason, which the email
includes. Approving an application also emails the organization inbox,
info@afterhoursoutreach.ca, with the applicant, the approving organizer, and a
link to their profile.

Changing active status, roles, an event's time, type or meeting point, or event
cancellation, approving patrols from an event roster, and moving or removing a
volunteer's sign-up email the affected volunteers. Other event edits, such as
spots, the registration deadline, visibility or the map link, save at once without
email. A reason may accompany relevant changes. If access
revocation cancels future sign-ups, their cancellation emails are included.
Delivery failure leaves the underlying change saved and exposes pending delivery
for follow-up. Organizers can retry pending notifications; unresolved older
deliveries require investigation.

Adding volunteers with accounts to an upcoming event emails them unless the
organizer clears the option. Names without an account, and additions to past
events, send nothing. A waiting addition holds no place and blocks no other
change to the event, so it can fail if the event fills up first.

Volunteer self-service sign-ups and cancellations, event creation, and orientation
completion confirm on screen without sending email.

### Undo timer

An organizer change that would email anyone, and any event cancellation or
deletion, including a recurring event's earlier last date, waits five minutes
before it is made, or until 15 minutes before the event it changes starts if that
is sooner. Closer than that, an edit is made at once, while a cancellation or
deletion still waits one minute. It is made even if its organizer signs out, as
long as they are still an active organizer. The organizer who made it sees a
corner chip with the countdown on every page, which opens to a toast for each
change. Every organizer sees the countdown on the changed item, with the
organizer's name when someone else made it; only the organizer who made it can
undo it or make it now, from there. Volunteers see no change while it waits, but
sign-ups cannot take places that a waiting capacity change would remove. Other
changes to the same item wait until it is made or undone; an edit refused for
this shows the waiting change as a toast. Undoing an edit reopens its form as it
was entered. A change that fails when its timer ends stays in its organizer's
toasts with the reason.

## Unfinished applications

An application is unfinished while its form is an unsent draft, or while it is sent
but still waiting on an applicant step (**In Progress** on the Applications page).

- Send one reminder after 3 days without a change. It gives the last date to finish
  before the application is deleted, and includes no answers.
- That date is 30 days after the last change, and never sooner than 27 days after the
  reminder, including for applications that were already older. A later change
  starts a new wait with its own reminder and date.
- After that date, delete the application and its answers and email the person to
  say so. Their sign-in account stays, so they can apply again.
- Never include anyone ready for review, rejected, approved, inactive or an
  organizer, or anyone an organizer has made a decision on or who has ever had a
  sign-up.

Local development and hosted branch previews send none of these emails and delete
nothing.

## Medic certification reminders

Reminder behavior exists in the implementation, with production activation
dependent on the configuration described in
[Deployment](/implementation/deployment/).

- Eligibility requires a verified, active volunteer account, the medic team,
  a recognized structured certification, and a valid expiry date. Legacy free-text
  certification answers are not inferred.
- Send a warning once when the certificate enters the 30-calendar-day expiry
  window, including the expiry day.
- Send a separate expired message starting the following day. A certificate is
  valid through its expiry date; calendar comparisons use America/Vancouver.
- Catch-up includes certificates already within the warning window and expiry
  dates from the previous seven calendar dates. Older expiries are not backfilled.
- A renewed expiry date starts a new reminder cycle. Renewal, loss of eligibility,
  changed recipient, or leaving the applicable window cancels stale pending mail.
- Reminder retries must avoid duplicate messages. Unresolved delivery after the
  retry window requires manual follow-up.

Local development and hosted branch previews do not send these reminders.
Certificate verification and uploads ([#56](https://github.com/After-Hours-Outreach-Initiative/afterhoursoutreach.ca/issues/56)) and hours tracking
([#57](https://github.com/After-Hours-Outreach-Initiative/afterhoursoutreach.ca/issues/57)) are separate open questions.
