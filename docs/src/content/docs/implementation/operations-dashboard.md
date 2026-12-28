---
title: Dashboard administration
description: Use the local operations dashboard to administer D1 application data and monitor delivery, usage, and email sending.
---

The [Operations dashboard](/dashboard/) changes **real remote databases**, including
production, from the local documentation site. It is not the app's local database.

## Setup

```sh
pnpm exec wrangler login
pnpm docs:dev
```

Then open [http://127.0.0.1:4322/dashboard/](http://127.0.0.1:4322/dashboard/). It uses
your Wrangler login and the account in `wrangler.jsonc`. To use another account, set
`DOCS_DASHBOARD_ACCOUNT_ID` in `docs/.env.local` and restart the docs server.

A limited API token needs **D1 Read** to look, **D1 Write** to change anything, and
**Account Analytics Read** for usage and email numbers.

## Safeguards

- Only the database in `wrangler.preview-migrations.jsonc` counts as preview, whatever
  the others are called. Production and every other database start **read-only**. Type
  the exact name to unlock writes for ten minutes.
- Every change has a review showing the database, target, and consequences. Read the
  database name before applying it. Reviews expire after two minutes and work once.
- Deletions and event cancellations also need typed confirmation.
- If the record changed since the review, the change is refused. Refresh and review
  again.
- There is no SQL console, migration, export, restore, or reset.

**Never expose this server** through a tunnel, proxy, LAN address, or public hosting.
Anyone who can use it is an administrator. Sessions end after 30 minutes without use,
or eight hours in total.

## Users and approvals

Search and filter users, change application and patrol approvals, roles, and active
status, sign someone out everywhere, or delete an account.

- **No action here sends an email.** Tell affected people yourself.
- New organizers need a verified email and an active, approved application. This is
  also how to make the first organizer. The last one cannot be demoted, deactivated,
  or deleted.
- Deactivating someone, or revoking an approval, cancels the future registrations it
  affects. Restoring access does not bring them back.
- Patrol approvals are recorded under an existing organizer. The local activity log
  shows who really made them.

### Permanent deletion

Prefer deactivation when the history should remain. Deletion removes the records shown
in its review, and is blocked if the person created events or approved other people.

It is not a complete privacy erasure. Sent emails, stored event emails, backups, and
the local activity log can still hold their details.

## Events and registrations

Shows up to 60 events and 50 recurring series. You can change an upcoming event's
visibility, registration, or capacity, cancel it, or remove a registration. Changes
affect **only that event**, not its series. Use the website to create events or edit a
series.

## Monitoring

- **Email and jobs:** delivery statuses, and Cloudflare's email numbers for the last 31
  days against the 200-a-day and 3,000 limits. "Sent" means accepted by Cloudflare, not
  delivered to an inbox.
- **Database health:** seven days of D1 usage. This is not an integrity check or a
  backup.
- **Activity:** the latest 100 changes made from this computer. The full log is
  `.wrangler/docs-dashboard/activity.jsonl`, and is not shared or tamper-proof.

Numbers can lag and are cached for a minute.

## If the connection drops

A network error can leave the outcome **unknown**: the change may have been saved even
if the response was lost. A "started" entry with no result means the same. Nothing is
retried, so refresh and check before trying again.
