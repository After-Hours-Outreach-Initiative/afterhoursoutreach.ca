---
title: Docs site
description: Run and maintain the local documentation site.
---

A local-only Starlight site. It is not deployed or part of the application build, and
reading it needs no database, credentials, or running application.

## Read locally

From the repository root:

```sh
pnpm install
pnpm docs:dev
```

Open [http://127.0.0.1:4322](http://127.0.0.1:4322). The server runs in the background.

| Command            | Purpose                                   |
| ------------------ | ----------------------------------------- |
| `pnpm docs:status` | Check whether the docs server is running. |
| `pnpm docs:logs`   | Read the docs server logs.                |
| `pnpm docs:stop`   | Stop only the docs server.                |
| `pnpm docs:check`  | Validate the docs project and content.    |

Search is disabled because it needs a production build.

## Edit the documentation

Pages live in `docs/src/content/docs/`, in a folder for each section:

| Folder            | Purpose                                                        |
| ----------------- | -------------------------------------------------------------- |
| `planning/`       | Privacy planning. Other work is in GitHub issues.              |
| `specification/`  | Agreed workflows, permissions, and product behavior.           |
| `implementation/` | Architecture, code, integrations, development, and operations. |

- Keep requirements in Specification and link to them instead of repeating them. Mark
  agreed but unbuilt behavior as **Planned**.
- Give each page `title` and `description` frontmatter. The title becomes the page's
  heading, so do not repeat it.
- Name files in lowercase with hyphens; the path becomes the URL. Link to those URLs,
  such as `[Events](/specification/events/)`, not to `.md` files.
- Add new pages to the sidebar in `docs/astro.config.mjs`, restart the server, and run
  `pnpm docs:check`.
- Do not write or run tests for this site.

## Email previews

[Email previews](/implementation/emails/) uses the application's own templates in
`src/data/email-templates.ts`. When adding an email or a variant, add a fictional
example in `docs/src/email-previews/catalog.ts`.

## Diagrams

Diagrams are `.excalidraw` files in `docs/public/diagrams/`, edited on the page that
shows them. **Save** writes the file; unsaved changes are lost on reload. Commit the
change afterwards. Saving refuses to overwrite a file that changed on disk after the
page loaded.

To add one, create the file, restart the docs server, and embed it in an `.mdx` page:

```mdx
import Diagram from "../../../components/Diagram.astro";

<Diagram
  name="system-overview"
  title="System overview"
  description="Explain the diagram's relationships in text for readers who cannot see the canvas."
  caption="An optional caption displayed below the editor."
/>
```

- Lay diagrams out left to right, with short labels. Split different levels of detail
  into separate diagrams.
- Label repositories by name, and include "Worker" in labels for Worker entry points
  and deployment targets.
- Embed logos in the file, grouped with their box, and always keep a text label. The
  current ones come from Simple Icons and SVG Logos (both CC0).
- **Agents:** edit the existing JSON instead of regenerating it. Keep element IDs,
  positions, bindings, logos, and groups unless the change needs them to move.
