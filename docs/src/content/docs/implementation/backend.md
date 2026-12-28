---
title: Backend
description: Server stack, database ownership, and generated migration workflows.
---

## Stack

- Astro with the `@astrojs/cloudflare` adapter. Account and event pages render on
  the server; public content can be static.
- Cloudflare D1, with Drizzle for the schema and migrations.
- Better Auth for [sign-in and sessions](/implementation/accounts/).
- Cloudflare Email Service for [email](/implementation/notifications/).

HTTP endpoints live under `/api/v1/`. This keeps event requests outside the
`workers.dev/api/event` adblock rule.

## Database and business rules

[`src/server/db/`](https://github.com/After-Hours-Outreach-Initiative/afterhoursoutreach.ca/blob/main/src/server/db/README.md)
holds the schema, triggers, queries, and persisted business workflows. HTTP
handling, authentication, and email transport stay outside.

After changing `schema.ts` or `triggers.sql`:

1. Run `pnpm db:generate` and commit the new files in `drizzle/`. Never edit them by
   hand; `pnpm db:check` and the tests detect it.
2. Run `pnpm db:migrate:local` so the development database matches the code.

[Deployments](/implementation/deployment/) apply migrations to the remote databases.
