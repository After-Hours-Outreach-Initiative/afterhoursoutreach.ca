---
title: Privacy planning
description: Where the privacy policy and code disagree, open decisions, and evidence to confirm.
---

Checked against the code on **December 26, 2026**. The
[Privacy specification](/specification/privacy/) holds the agreed rules.

## Policy and code discrepancies

Each needs either the [policy](https://github.com/After-Hours-Outreach-Initiative/afterhoursoutreach.ca/blob/main/src/pages/privacy.astro)
or the code to change.

| Area                 | Policy                                       | Code                                                                                                 |
| -------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Event lists          | Only organizers see who is coming.           | Eligible volunteers see display names, category, and medic mark for upcoming events.                 |
| Legal names          | Cannot be changed in the profile editor.     | Can be changed. Only the birth date is locked.                                                       |
| Emails about changes | Sent when an organizer chooses to send them. | Always sent for the changes in [Organizer changes](/specification/notifications/#organizer-changes). |
| Review-ready email   | Includes the submission time.                | Includes only the applicant's name and a review link.                                                |

## Open questions

- Should the sign-in form have its own short privacy notice? It relies on the link in
  the footer.
- How do manual reviews find inactive drafts, accounts, profiles, event records, and
  provider copies? See [#48](https://github.com/After-Hours-Outreach-Initiative/afterhoursoutreach.ca/issues/48) and
  [#64](https://github.com/After-Hours-Outreach-Initiative/afterhoursoutreach.ca/issues/64).
- What records the information used for a later approval or access decision? Original
  submissions and edit logs do not capture it.
- How are the records that stay after account deletion removed on request?

## Evidence to confirm

The code cannot show whether these have happened. Record an owner and evidence for each:

- the Privacy officer role is filled, and the inbox is monitored;
- requests have been answered, and retention reviews done;
- volunteers with access are trained, and a breach response has been practiced;
- a database restore accounts for earlier deletions;
- Cloudflare's storage location, tracking settings, and retention still match the
  policy. Check again when hosting changes.

## Legal reference

BC's Personal Information Protection Act applies. Its
[section 35](https://www.bclaws.gov.bc.ca/civix/document/id/complete/statreg/03063_01#section35)
requires keeping information used for a decision about someone for at least one year.
The privacy commissioner has [guidance](https://www.oipc.bc.ca/resources/guidance-documents/)
and [resources for private organizations](https://www.oipc.bc.ca/for-private-organizations/).
