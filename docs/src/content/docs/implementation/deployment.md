---
title: Deployment
description: Branch preview and production deployment procedures and safeguards.
---

- Domain: [afterhoursoutreach.ca](https://afterhoursoutreach.ca), registered with
  Porkbun, with DNS on Cloudflare
- Hosting: Cloudflare Worker `afterhoursoutreach-ca`
- Code: [GitHub](https://github.com/After-Hours-Outreach-Initiative/afterhoursoutreach.ca)

## GitHub builds

**Merging to `main` publishes the live site.** Cloudflare Workers Builds, connected
through the **Cloudflare Workers and Pages** GitHub app, builds `main` for production
and every other branch as a preview. There is no GitHub Actions workflow.

| Target     | Build command        | Deploy command        |
| ---------- | -------------------- | --------------------- |
| Production | `pnpm build`         | `pnpm deploy`         |
| Preview    | `pnpm build:preview` | `pnpm deploy:preview` |

Manual deployments use the same two steps. Deploy scripts do not rebuild, so run the
matching build first. Builds and tests never deploy or change a remote database.

Manage the build settings with `cf`, which signs in separately from Wrangler. Do not
trigger a production build just to check a settings change.

## Migrations

Both deploy scripts check their database target and apply pending migrations before
uploading the Worker. A failed migration stops the deployment.

- The two steps are not atomic, and rolling back the Worker does not undo a
  migration. Keep migrations compatible with the Worker that is already live.
- Destructive schema changes and data backfills need a separately reviewed rollout.
- Never point production at the shared preview database.

## Branch previews

- URL: `<branch-slug>-afterhoursoutreach-ca.ivanzheng9905.workers.dev`
- Settings: `previews` in `wrangler.jsonc`
- **All previews share one database**, `afterhoursoutreach-staging`. To give a branch its
  own, change both its bindings and `wrangler.preview-migrations.jsonc`.
- Previews show a banner, show sign-in emails on screen, send no other email, and
  never connect to Discord. Development account controls are excluded.

A migration that reaches the shared database from one branch and then changes before
it merges makes later previews fail, because its tables already exist. Someone with
Cloudflare access then has to export a backup, rebuild that database, and run
`pnpm db:migrate:preview`. Rebuilding removes every preview account and event. Never do
this to production.

`pnpm db:seed:preview` adds sample volunteers, events, and orientation sign-ups. It
refuses production, sends no email, keeps existing records and edits, and never runs
by itself. To become the first organizer there, see
[Organizer access](/implementation/accounts/#organizer-access).

## Secrets and configuration

- `BETTER_AUTH_SECRET` is required everywhere.
- Email uses the `EMAIL` binding, which needs Email Sending enabled for the domain.
  Previews have no binding.
- Discord needs its own [IDs and secrets](/implementation/discord/#bot-and-server-setup).
  Never put production Discord credentials in previews.
- `AUTH_BASE_URL` pins production sign-in links to `https://afterhoursoutreach.ca`.
  Previews leave it empty to use their own URL. Forwarded-host headers are never used.

For previews, use `wrangler preview base-config secret put NAME` to cover new ones, or
`wrangler preview secret put NAME --name BRANCH` for one that exists.
