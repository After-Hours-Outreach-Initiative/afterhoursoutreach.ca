---
title: Testing
description: Run isolated Vitest and Playwright tests for the application.
---

| Command              | Coverage                                                             |
| -------------------- | -------------------------------------------------------------------- |
| `pnpm test`          | Unit tests, and auth and database tests inside the Workers runtime   |
| `pnpm test:watch`    | The same, rerun on changes                                           |
| `pnpm test:accounts` | Builds production, then tests the built Worker and its browser flows |
| `pnpm test:preview`  | Builds a preview, then tests the built preview Worker                |
| `pnpm test:ui`       | Browser tests on their own servers and disposable databases          |

No test uses a remote database or your development data.

For what to try by hand before a change goes live, see
[Tricky cases to check](/implementation/test-scenarios/).

Run a single file with, for example:

```sh
pnpm exec vitest run --project runtime tests/auth.test.ts
pnpm exec vitest --project unit tests/event-time.test.ts
pnpm test:ui tests/ui/local-accounts.spec.ts
```

Run files in `tests/worker/` and `tests/preview/` whole: their cases depend on earlier
ones.

## Workers runtime tests

The `runtime` project runs in `workerd` with a real local D1 database, reset and
migrated before every case. When adding a file to it, list the file in both the
`runtime` and `unit` projects in `vitest.config.ts`. Keep its compatibility date and
flags the same as in `wrangler.jsonc`.

These tests run as a production build. Development controls are tested in `tests/ui/`.

## Browser tests

Use `pnpm test:ui`, not `playwright test`. It copies the working tree, starts its own
servers and databases, and removes them afterwards. Logs stay in `test-results/ui/`.

- Tag a test `@serial` if it needs the sample data to itself or is sensitive to load.
- Set `PLAYWRIGHT_BASE_URL` to a deployed HTTPS address to run only the read-only
  checks there:

```sh
PLAYWRIGHT_BASE_URL=https://your-preview.workers.dev pnpm test:ui
```
