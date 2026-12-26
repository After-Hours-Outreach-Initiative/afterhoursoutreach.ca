---
title: Tricky cases to check
description: Edge cases to try before a change goes live, and what should happen.
---

Before a change goes live, go through **Every change** and the section it touches.
[Automated tests](/implementation/testing/) already cover most of the rest. Cases
marked **By hand** have no full test, so someone has to try them.

## Every change

- **Everyone it touches (by hand):** try it signed out, and as an applicant, new
  volunteer, outreach volunteer, Medic, and organizer. Each sees only their own
  controls.
- **On a phone (by hand):** use a real iPhone and an Android phone. Tapping,
  scrolling, Back, and the bottom bar all work.
- **After a refresh (by hand):** what was saved is still there.
- **Already live (by hand):** nothing that worked before is missing.

## Accounts and applications

- **Two sign-in emails:** only the newest code and link work.
- **Email opened on another device:** the code works, the link doesn't.
- **Signed out halfway through the form:** the answers are still there after signing
  back in.
- **Same draft on two devices:** if the same answer differs, the applicant chooses
  which to keep.
- **Submit pressed twice, or the connection drops:** one application is saved.
- **Two organizers decide at once:** the second is told that it changed.
- **Approval undone within five minutes (by hand):** no email goes out, and the
  organizer's message is still there.
- **Last active organizer:** can't be deactivated, made a volunteer, or deleted.

## Registering for a patrol

- **Two people take the last spot:** one gets it, and the other is told it's full.
- **Only reserved spots left:** Medic and new volunteer places refuse everyone else.
- **New volunteer:** sees only Orientation + Patrol.
- **Access removed while registered:** a deactivated volunteer, or one whose
  application approval is revoked, comes off later patrols. Without patrol
  approval, they keep only Orientation + Patrol.

## During a patrol

- **First 30 minutes:** volunteers can still register and unregister.
- **After 30 minutes:** **Unregister** stays, greyed out, until the patrol ends.
  Organizers can still register and unregister themselves.
- **Patrol past midnight:** 10 p.m. to 1 a.m. stays **Ongoing** until 1 a.m.
- **Who's there:** volunteers see the other names until the patrol ends.
- **Account deleted or deactivated mid-patrol (by hand):** they stay on this
  patrol's list and come off later ones.

## After a patrol

- **Volunteer list:** organizers can still add, edit, move, and remove people when a
  patrol is closed, hidden, or past. A cancelled patrol can't change.
- **Move to a full patrol:** refused, and the person stays where they were.
- **Naloxone kits:** the count after can't be more than before. If two organizers
  save at once, the second is told to refresh. Volunteers never see the counts.

## Organizer changes and emails

- **Two organizers edit one patrol:** the second is told that it changed, and nothing
  is overwritten.
- **Fewer spots than people registered:** refused.
- **Undo within five minutes (by hand):** nothing changes, no email goes out, and the
  form reopens as it was.
- **Change close to the start:** within about 15 minutes, edits happen at once, and
  cancelling still waits a minute.
- **Added volunteer waiting while the patrol fills up (by hand):** the addition fails,
  and the organizer sees why.
- **One date of a recurring patrol edited, then the following ones:** the edited date
  keeps its own details.
- **Cancelled date restored:** it comes back without its earlier registrations.
- **Email fails:** the change stays saved, and a retry emails only those who missed it.

## Known gaps

What the site does today, so these don't surprise anyone testing:

- **Recurring patrol made hidden:** people already registered can't see it or
  unregister, though they're still on the list. A one-time patrol stays visible to
  them.
- **Start at 11:30 p.m. or later:** with the usual end time, the patrol stays
  **Ongoing** for about a day.
- **End time set to one that has passed:** the patrol moves to past events and can't be
  edited back.
- **Overlapping patrols:** one person can register for both.
- **Expired Medic certification:** still counts as a Medic
  ([#56](https://github.com/After-Hours-Outreach-Initiative/afterhoursoutreach.ca/issues/56)).
- **Rejected applicant:** can't edit and resubmit yet, once or more than once
  ([#38](https://github.com/After-Hours-Outreach-Initiative/afterhoursoutreach.ca/issues/38)).
