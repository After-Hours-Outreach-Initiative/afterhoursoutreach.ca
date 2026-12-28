---
title: Local development
description: Run the application locally, simulate integrations, and use reusable development accounts.
---

## Run the application

Use the Node.js version in `.node-version` and the pnpm version in `package.json`.
That Node.js version knows about B.C.'s 2026 move to permanent UTC−7, so event times
match the live site.

1. Run `pnpm install`.
2. Set `BETTER_AUTH_SECRET` in `.dev.vars` to any 32 characters or more.
3. Run `pnpm dev`. It applies local migrations, starts the server in the background
   at `http://localhost:4321`, and adds sample accounts and events the first time.

Data persists under `.wrangler/state/`. Remote databases are never used, and no email
is sent: sign-in emails appear in a dialog. Phones on the same network can open the
dev server's LAN address.

## DEV panel

Press **Alt+Z** or use the **DEV panel** button to switch between accounts without
signing in.

- **Account states** puts a temporary account at a chosen stage, such as a draft
  application, a booked orientation, or an inactive medic. Each click starts that
  stage afresh and discards what you did in the last one. **Visitor** signs out.
- **Application steps** submits, completes, or approves the application of the account
  you are using. No email is sent.
- **Existing accounts** lists saved accounts, which keep their changes. Click the
  trash button twice to delete one. Built-in sample accounts cannot be deleted.
- **Seed local accounts** adds missing sample accounts and events and keeps edits.
  `pnpm db:seed:local` does the same.
- **Reset local data** deletes every local account and event, including your own, and
  seeds again.

Create other accounts through the normal sign-in form. The accounts and their stages
are defined in `src/dev/accounts.ts`.

## UI playground

Open <http://localhost:4321/dev/ui> or choose **UI playground** in the DEV panel. It
shows the site's real components with fictional data, including slow, failed, and
conflicting responses, and never changes the database. Add new examples under
`src/dev/ui/`.

## Home-screen icons

Replace `public/icons/app-icon.svg` with a square SVG, run `pnpm icons:generate`, and
commit the generated PNGs. Keep padding around the artwork so Android's icon masks
don't crop it. Browser favicons are managed separately.

## Keep development tools out of hosted builds

Development code lives in `src/dev/`, but the folder alone does not exclude it. Load
it only through dynamic imports guarded by `import.meta.env.DEV`; type-only imports
are safe. Never put development assets in `public/`, which is copied into every build.
The Worker tests check that the development endpoints return `404` in production and
preview builds.
