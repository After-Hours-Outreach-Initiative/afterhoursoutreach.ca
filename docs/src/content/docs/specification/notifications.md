---
title: Notifications
description: Account messages, organizer changes, and medic certification reminders.
---

When the application sends email. See [Email previews](/implementation/emails/) for the
messages and [Notification delivery](/implementation/notifications/) for sending and
retries.

## Account messages

Sign-in, and confirming a new account email address before the change takes effect.
Once it does, tell the old address.

Organizers can choose in their account settings to get an email when an application is
ready to review.

## Organizer changes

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
email. A reason may accompany relevant changes. If access revocation cancels future
sign-ups, their cancellation emails are included. If an email fails, the change stays
saved and the organizer can retry it.

Adding volunteers with accounts to an upcoming event emails them unless the
organizer clears the option. Names without an account, and additions to past
events, send nothing. A waiting addition holds no place and blocks no other
change to the event, so it can fail if the event fills up first.

Volunteers' own sign-ups and cancellations, and new events, send no email.

### Undo timer

An organizer change that would email anyone, and any event cancellation or
deletion, including a recurring event's earlier last date, waits five minutes
before it is made, or until 15 minutes before the event it changes starts if that
is sooner. Closer than that, an edit is made at once, while a cancellation or
deletion still waits one minute. It is made even if its organizer signs out, as
long as they are still an active organizer.

The organizer who made it sees a corner chip with the countdown on every page, which
opens to a toast for each change. Every organizer sees the countdown on the changed
item, with the organizer's name when someone else made it; only the organizer who made
it can undo it or make it now, from there. Undoing an edit reopens its form as it was
entered, in the browser tab that made it. A change that fails when its timer ends stays in its organizer's toasts with
the reason.

Volunteers see no change while it waits, but sign-ups cannot take places that a waiting
capacity change would remove. Other changes to the same item wait until it is made or
undone; an edit refused for this shows the waiting change as a toast.

## Medic certification reminders

- They go to verified, active accounts on the medic team with a recognized
  certification and a valid expiry date. Old free-text certification answers do not
  count.
- One warning is sent when the certificate is within 30 days of expiring, and one
  message the day after it expires. It is valid through its expiry date, in Vancouver
  time.
- Someone found late still gets the message for up to seven days after expiry.
- A new expiry date starts again. Renewing, or no longer qualifying, cancels a waiting
  reminder.

Certificate verification and uploads
([#56](https://github.com/After-Hours-Outreach-Initiative/afterhoursoutreach.ca/issues/56))
and hours tracking
([#57](https://github.com/After-Hours-Outreach-Initiative/afterhoursoutreach.ca/issues/57))
are separate open questions.
