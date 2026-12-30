---
title: Events
description: Patrol and orientation visibility, sign-ups, and organizer management.
---

Product rules for patrols, orientations, sign-ups, and organizer management. See
[Event implementation](/implementation/events/) for API and persistence details.

Patrols and orientations show up at the bottom of the `/volunteer` page. An
active account with an organizer-approved application is required to view events or
sign up for either. Organizers retain access through their role.

## Orientations

New volunteers usually sign up for an orientation first. Patrol signups require
an organizer's patrol approval, usually given from the orientation roster. An
orientation booking is not required for approval and does not grant it.

Progression and avatar colours follow manual approval everywhere: volunteers awaiting
patrol approval are blue, patrol-approved outreach volunteers are green, and
patrol-approved medic-team volunteers are red. Orientation bookings never change a
category, medic eligibility, or reserved-place counts. Volunteers awaiting
patrol approval may book multiple upcoming orientations, subject to each event's
capacity, reserved places, and recurring signup window.

Orientations use the same cards, edit view, and volunteer list as patrols.

## Event list

A list of event cards for patrols and orientations, each consists of the date,
the start time, the meeting location, and how many spots are left. An event stays
in the upcoming list, marked **Ongoing**, until its end time (11:30 p.m. by
default), then moves to past events. Cards don't show the end time; organizers
see it when editing.

Volunteers can register and unregister until each event's registration deadline,
set in minutes after the start (30 by default), or until the event ends if that
is sooner. After that, a registered volunteer's **Unregister** button stays greyed
out until the event ends. Organizers can register and unregister themselves until it ends. Volunteers can
see who else is registered until then too.

From 12 hours before a patrol, organizers can record the naloxone kits before and
after it in one form on its card, the same at any time. Once both are in, the card
shows the difference as the kits distributed. Either count can be corrected later.
Volunteers don't see these counts.

Event cards update when events or application approval change. Updates preserve
filters, focus, and unsaved editor drafts.

## Views per type of user

There are 3 types of users:

1. Visitor: not signed in
2. Volunteer: signed in with an email
3. Organizer: signed in with the organizer role

### 1. Visitors

The homepage links to volunteer application/sign-in. Applications use `/apply`. Event details are not
available to visitors, including through direct requests. Background updates must not reveal event
activity to visitors or pending accounts.

### 2. Volunteers

Each event has a sign up button, which adds a green "Signed up"
badge and the sign up button turns into a cancel button.

Volunteers awaiting application approval cannot view events. After application
approval, volunteers who have not been approved for patrols can sign up for orientations.
Patrols are shown without a sign up button, with a note that organizer approval
is required.

### 3. Organizers

Each event has an extra edit button and a roster details dropdown.

Recurring series show their dates for the next two months to volunteers. A
series repeats every 1 to 8 weeks and starts within the next two months, so it
always has a date to edit.

Saving a recurring date asks whether to apply the change to **This event**,
**This and following events** or **All events**. Cancelling asks the same in
the cancel form. Only the fields the organizer changed apply to the other
dates. All events means every upcoming date, including dates edited on their
own; this and following events skip those. Past dates never change with them.
Changing how often the series repeats or its last date applies only to this and
following events or all events, and cancels upcoming dates that no longer fit.
Changing it back brings those dates back. Cancelling this and following events
sets the last date to the day before, so it can be extended later.

Cancelled recurring dates stay in the organizer's event list, marked
**Cancelled**. Their card shows **Restore** instead of **Edit**, which brings
the date back with the series' current details, unless it was edited on its
own, and without its earlier registrations. Volunteers and the calendar don't
show cancelled dates.

**Select** shows a checkbox tab on top of each upcoming event card. While
selecting, a bar at the bottom of the screen shows the selection count with
**Select all**, **Clear**, and **Bulk edit**.

Bulk edit lists the selected events as compact cards above the event fields.
Fields shared by every selected event are prefilled; fields that differ are
blank and stay unchanged unless filled in. Only edited fields are saved. A new
start time applies to each event on its own date.

**View as** shows the volunteer event list as a volunteer type (new volunteer,
new medic, outreach volunteer, or medic) or as a specific active volunteer. The
preview is read-only: registration buttons appear as that viewer would see them
but are disabled.

### Edit view

A popup for editing event details, public visibility, or cancelling the event.
The single **Public visibility** toggle shows the event to approved volunteers
and opens registration when on; when off, only organizers and existing
registrants can see it, and volunteers can't register. Existing spots are
not cancelled. New events default to off. “Public” does not grant visitor or
pending-account access.

Past events stay editable, one at a time: title, type, date, times, location, and
visibility. Places and the registration deadline no longer apply, so the popup
leaves them out. These edits don't send email, and a past event can't be
cancelled. Moving the end time later makes the event current again. Moving it to an
upcoming date applies its places again and emails registered volunteers.

### Event volunteers list

The bottom of the event card has a roster details element that shows the list
of volunteers when expanded. Organizers can add, edit, move, and remove
volunteers at any time: before registration opens, while the event is closed or
hidden, and after it has passed. Cancelled events can't change. Spots and medic and
new volunteer places only limit volunteers. Adding or moving someone past them on
an upcoming event asks the organizer to confirm; once an event starts, it doesn't
ask. Spots can also be set below the number registered: nobody loses their place.

**Edit volunteer** corrects the name, New volunteer, and Medic badges of someone
an organizer added by name. People with accounts edit their own details. A move
can go to any other listed event, upcoming or past.

When an account's upcoming registration is moved or removed, the organizer can
add a reason message, and an email can optionally be sent to the volunteer
including the reason message. Moving someone from a past event to an upcoming
one emails them; other changes to past events don't. The
organizer is prompted to save with or without email; no email is sent or queued
unless they choose to send one. Event edits/cancellations and volunteer
access/role changes use the same optional email prompt.

On an orientation, the list also has a completed checkbox for each volunteer.
