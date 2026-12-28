# Database and business rules

This directory is the source of truth for the application's persisted business
operations. Edit files here, not generated SQL in `drizzle/`.

## Where rules live

| Source                                                                       | Responsibility                                                         |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `schema.ts`                                                                  | Tables, defaults, relationships, checks, and unique indexes            |
| `triggers.sql`                                                               | Rules that must hold for every write, such as eligibility and capacity |
| `access.ts`, `policy.ts`                                                     | Authorization, and the reasons shown when someone can't register       |
| `events.ts`, `event-*.ts`, `orientation-check.ts`                            | Events, sign-ups, and their limits                                     |
| `patrol-series.ts`                                                           | Recurring series                                                       |
| `volunteers.ts`                                                              | Approval, activation, roles, and the cancellations they cause          |
| `profiles.ts`, `application-*.ts`, `naloxone.ts`                             | Applications, drafts, progress, and profile edits                      |
| `notifications.ts`, `submission-notifications.ts`, `medic-certifications.ts` | Waiting emails and their retries                                       |
| `rate-limits.ts`, `sessions.ts`, `account-deletion.ts`                       | Sign-in limits, sessions, and account deletion                         |
| `errors.ts`                                                                  | Turns database errors into messages that are safe to show              |

`policy.ts` only previews the sign-up rules; the triggers enforce them. Writes recheck
the person's live session and permissions.

HTTP handling stays in `src/pages/api/v1/`, Better Auth in `src/server/auth/`, and email
sending in `src/server/`. They call the operations here instead of writing their own
SQL. Development fixtures live in `src/dev/` and `scripts/`.

## Names that mislead

- `volunteer_status.registration_approved` is application approval. Code calls it
  `applicationApproved`; the old `registrationApproved` input and audit entries remain.
- `profile.registered_at` is when the application was submitted.
- `applicationSubmitted` and `hasApplied()` mean a saved profile exists, not approval.
- Every event is a patrol. `event.type` is a leftover: use `includes_orientation`, and
  fall back to `type = 'orientation'` when it is null.
- Audit rows named `orientation_completed` are from a removed feature and are left out
  of the audit log.

## Older profiles

Never guess, clean up, or fill in answers that older profiles lack.

- `preferred_name` may hold a full name from before names were split. These volunteers
  can keep it while first and last name are both blank. New applications need both.
- `heard_about_us` is the original free text. New answers use
  `heard_about_us_sources` and `heard_about_us_other`.
- Profiles without a submission snapshot or Code of Conduct record keep them empty.
- `discord_requirement` exists only for people who applied after Discord linking was
  added. Everyone else is exempt.

Display names are the preferred first name (or first name) and the last initial.
Saving a profile updates `user.name` to match. Directories still search full names.

## Application progress

An application is ready for review once the form is submitted and Naloxone 101 is
confirmed, and complete once approved. Discord linking is temporarily disabled.

Only an organizer's patrol approval turns a new volunteer into an outreach volunteer.
Orientation bookings never do. Approving from an event's list also records the approver
on that sign-up; its **Approved by** line shows only that.

`application_draft` holds one private draft per account, which may be incomplete. Each
write checks the session, the previous revision, and that nothing was submitted.
Submitting deletes the draft in the same batch, so a late autosave cannot bring it back.

## Capacity

Each person takes one place and counts in one category, everywhere:

- **New volunteer:** not approved for patrols, including on the medic team
- **Medic:** approved for patrols and on the medic team
- **Outreach volunteer:** everyone else

`min_medic_spots` and `min_new_volunteer_spots` reserve places, and
`max_new_volunteers` caps new volunteers. The last two apply only with orientation.
Each is 0 to 100. After adding someone:

```
total + max(0, minMedicSpots - medics) + max(0, minNewVolunteerSpots - newVolunteers)
```

must not exceed the event's capacity.

- Triggers check this for every sign-up, move, and limit change. A failed move undoes
  everything, including its cancellation and emails.
- An edit is refused if existing bookings don't fit it. Bookings from before a rule
  changed stay valid and can still be cancelled.
- `availableSpots` covers capacity only. Check `signupBlockReason` as well.
- `medicMark` is only the plus on an avatar. It never counts toward medic places.

Volunteers without patrol approval see only events with orientation. The queries enforce
this, not the page.

## Volunteers added by name

These are `signup` rows with no `user_id`, and `manual_name`, `manual_medic`, and
`manual_new` instead. They follow the same capacity rules, have no profile or approval,
and never receive email. Never create placeholder accounts for them.

## Recurring series

A date's series, original date, and event ID never change, even when the event moves to
another day. Dates are created when someone loads the list, up to two months ahead, and
nobody can sign up beyond that. The first date and time zone are fixed. The interval is
1 to 8 weeks, so a series always has a date to edit.

- `savePatrolSeries` creates a series or changes its defaults and last date. New
  defaults apply only to dates not created yet.
- `updatePatrolSeriesFrom` is **This and following** or, with scope `all`, **All
  events**. It changes created dates too, but only the fields it is given. It stores a
  template from that date on and replaces later templates. A new interval restarts the
  schedule from that date.
- `saveEvent` changes one date. **This and following** keeps such edits; **All events**
  replaces them.
- `stopPatrolSeries` moves the last date to the day before. If nothing would remain, it
  sets `stopped_from`, which is permanent, like deleting the series.
- `restorePatrolOccurrence` reopens a cancelled date that is still on the schedule.
  Its bookings stay cancelled.

Upcoming dates that leave the schedule are cancelled with their bookings. They come back
if `updatePatrolSeriesFrom` includes them again, but not when only the series' own last
date is moved later. Past dates never change. If any date can't take an edit, none do.

## Generated migrations

```sh
pnpm db:generate --name=describe_change
pnpm db:check
```

Use these, not `drizzle-kit generate`: Drizzle can't declare SQLite triggers, so
`scripts/generate-db.ts` adds them from `triggers.sql`. It never connects to a database.

- Commit everything it writes to `drizzle/`, and never edit or delete a migration that
  has been applied.
- In `triggers.sql`, write one `CREATE TRIGGER` per `--> statement-breakpoint` section.
  Change the definition itself; the generator drops and recreates the old one.
- It refuses to rebuild a table when that would delete or change rows in another table.
  Write a data migration for those.
