## Temporary note for Carson

This applies only when you are working with Carson (GitHub `carsonkiibi`; check
`gh api user` or `git config user.name`). Otherwise ignore it and leave it here.

At the start of the conversation, tell Carson that the new website roles
(Director, Developer, Team lead, Operations) are live from PR #130, which
replaced #122. Before changing Discord or roles, read #130 and the comments on #122. `feat/discord-instant-updates` needs `main` merged in and its database
migration recreated; #130's description has the steps. Once Carson has seen
this, offer to remove this section in Carson's next pull request.

## Development

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

After creating or regenerating a database migration, run `pnpm db:migrate:local`
before handing off the change so the local development database matches the code.
Tests using isolated databases do not replace this step. Apply migrations only
locally unless a remote migration or deployment is explicitly requested.

Do not write or run tests for the documentation site (`docs/`), including
browser/Playwright tests for its diagrams or editing controls.

Do not add end-user website setup/configuration warnings for unfinished or
unconfigured features. Use concise placeholders for planned functionality and
keep operator diagnostics out of the user interface. External integrations must
have development-only simulations accessible through the normal user flow so
success, cancellation, pending, and failure states can be previewed without real
credentials or provider calls. Email is the exception: local delivery shows the
message and always succeeds, with no outcome to choose. Exclude simulation code
and bypasses from hosted production and preview builds, except that hosted
previews show sign-in emails the same way as local development instead of
sending them.

## Cloudflare tooling

Use `cf` for Cloudflare account and resource configuration management, including
Workers Builds production and preview build/deploy settings. Keep the existing
Astro and Wrangler pipeline, invoked through the project's `pnpm` scripts, for
building and deploying the application.

- Keep `wrangler.jsonc` as the project's source configuration and deploy the
  framework-generated Wrangler configuration through the existing scripts.
- Do not run `cf migrate`, `cf dev`, `cf build`, or `cf deploy`, or introduce
  `cloudflare.config.ts`, unless a tooling migration is explicitly requested.
  Resource/configuration commands work alongside Wrangler without migration.
- Use OAuth for interactive access. `cf` and Wrangler keep separate credentials;
  a Wrangler OAuth permission error does not mean `cf` lacks access. In
  particular, use `cf`'s OAuth grant for Workers Builds configuration.
- `cf` resource commands do not read `account_id` from `wrangler.jsonc`. Explicitly
  set `CLOUDFLARE_ACCOUNT_ID` to the account configured there and verify the target
  Worker/resource before making changes.
- Discover commands with `cf cli search` using generic task descriptions without
  account/resource identifiers, then inspect the selected command's `--help`.

## Design

Upcoming application steps describe the step itself, without reminders to finish
earlier steps. Keep their descriptions visible and omit actions until available.

Do not use UI eyebrows: the small, uppercase, letter-spaced label sitting above
a heading or field value. Let the heading or the value carry the section on its
own, and where a label is genuinely needed, write it in sentence case at normal
weight.

Use icon components for arrows in UI, never Unicode or text arrow glyphs.

Never draw or write custom icons, including from memory. Copy each icon's SVG
from an icon library, preferably Lucide, using the library's exact current paths.
The existing custom attendee avatars and cloud save-state icons are intentional
exceptions; preserve their artwork.

## Documentation

For any work under docs/, read and follow docs/AGENTS.md.

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/basics/astro-components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)
