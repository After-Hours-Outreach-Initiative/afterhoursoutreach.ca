---
title: Privacy in the code
description: Where the privacy rules for drafts, submissions, deletion, access, and cleanup are implemented.
---

Implements the [Privacy specification](/specification/privacy/).

| Rule                       | Where                                                                     |
| -------------------------- | ------------------------------------------------------------------------- |
| Autosave notice            | `src/pages/apply.astro`                                                   |
| Drafts                     | `src/server/db/application-drafts.ts`, `src/scripts/application-draft.ts` |
| Original submission        | `src/server/db/profiles.ts`; a trigger blocks changes                     |
| Fields that cannot change  | `profileReadOnlyFields` in `src/data/application.ts`                      |
| Account deletion           | `src/server/db/account-deletion.ts` and the `account_deleted` trigger     |
| Who sees event lists       | `listPublicRosters` in `src/server/db/events.ts`                          |
| Profile view and edit logs | `src/server/db/volunteers.ts`, `src/server/db/profiles.ts`                |

## Drafts

Every draft belongs to a generation. Discarding changes the generation, so a late save
from another tab or device is refused. The generation marker stays afterwards, without
any answers.

## What volunteers see of each other

Eligible volunteers get a display name, category, and medic mark for upcoming events
they can see. Profile fields and account IDs are never included.

## Cleanup

Nothing deletes old drafts, profiles, events, or audit records on a schedule.

`cleanupAuthRecords` in `src/server/db/rate-limits.ts` removes expired codes and abuse
counters, up to 100 of each, whenever someone signs in or changes their email. An
expired record can therefore stay until then.
