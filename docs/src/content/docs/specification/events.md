---
title: Events
description: Patrol and orientation visibility, sign-ups, and organizer management.
---

Patrols and orientations are listed on `/events`. An active account with an
organizer-approved application is required to view events or sign up for either.
Organizers retain access through their role.

See [Event implementation](/implementation/events/) for API and persistence details.

## Orientations

New volunteers usually sign up for an orientation first. Patrol signups require
an organizer's patrol approval, usually given from the orientation roster. An
orientation booking is not required for approval and does not grant it.

Volunteers awaiting patrol approval may book several upcoming orientations, subject to
each event's capacity and reserved places. See
[Roles and access](/specification/accounts/roles-and-access/) for the categories and
their avatars.

Orientations use the same cards, edit view, and volunteer list as patrols.

## Places

Organizers set three limits on each event:

- places reserved for medics (2 by default);
- places reserved for new volunteers, on events with orientation (2 by default);
- the most new volunteers it can take (4 by default).

A reservation holds places back; it is not a minimum for the event to go ahead. A medic
is a patrol-approved volunteer on the medic team. A medic awaiting patrol approval
counts as a new volunteer.

## Event list

A list of event cards for patrols and orientations, each consists of the title if it
has one, the date, the start time, the meeting location, and how many spots are left. An event stays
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

Cards update by themselves when events change, without losing filters or unsaved edits.

## Views per type of user

### 1. Visitors

The homepage shows the date and remaining spots of the next two events. Nothing else about
events is available to visitors or people awaiting application approval, including through
direct requests or background updates.

### 2. Volunteers

Each event has a **Register** button, which turns into **Unregister**.

After application approval, volunteers who have not been approved for patrols see and can
sign up for only the events that include an orientation.

### 3. Organizers

Each event has an extra edit button and a roster details dropdown.

Recurring series show their dates for the next two months to volunteers. A
series repeats every 1 to 8 weeks and starts within the next two months, so it
always has a date to edit.

Saving a recurring date asks whether to apply the change to **This event**,
**This and following events** or **All events**. Cancelling asks the same in
the cancel form. Only the fields the organizer changed apply to the other
dates. All events means every upcoming date, including dates edited on their
own; this and following events skip those. Past events never change. Changing
how often the series repeats or its last date applies only to this and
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

### Event volunteers list

The bottom of the event card has a roster details element that shows the list
of volunteers when expanded. Organizers can add, edit, move, and remove
volunteers at any time: before registration opens, while the event is closed or
hidden, and after it has passed. Cancelled events can't change. Adding or moving
someone still needs a free spot, and upcoming events keep their medic and new
volunteer places.

While registration is open, the row of avatars covers every spot: people who
registered are filled in, open spots are grey outlines, spots reserved for medics
have a cross, and spots reserved for new volunteers are green. An event nobody has
registered for shows only the outlines. The outlines go away once registration
closes.

**Edit volunteer** corrects the name, New volunteer, and Medic badges of someone
an organizer added by name. People with accounts edit their own details. A move
can go to any other listed event, upcoming or past.

When an account's upcoming registration is moved or removed, the volunteer is emailed,
with the organizer's reason message if there is one. Moving someone from a past event to
an upcoming one emails them; other changes to past events don't. See
[Organizer changes](/specification/notifications/#organizer-changes).

Once an event with an orientation has started, its list has an **Approve for patrols**
button for each volunteer awaiting patrol approval.
