---
title: Accounts and authentication
description: Sign-in, application persistence, rate limits, and organizer provisioning.
---

Implements the [Accounts specification](/specification/accounts/).

## Authentication

Better Auth's Email OTP plugin creates verified accounts and manages codes and
sessions. Each email holds a six-digit code and a link carrying the same code in
its URL fragment, which is never sent in an HTTP request. Local development and
branch previews show the email in a dialog instead of sending it.

- Both expire after ten minutes, and using either consumes both. Three wrong
  attempts or a new email also end them.
- The code can be read on another device, but the link only works in the browser
  that requested the email.
- Opening the link does not use the code; only **Confirm sign-in** does, so mail
  scanners cannot consume it.
- Sessions last 30 days and renew with use. Cookies are HttpOnly, SameSite=Lax, and
  Secure on HTTPS.
- The optional authenticator uses TOTP with backup codes. Accounts that enroll must
  use it at sign-in.

## Rate limits

D1 counters in `src/server/db/rate-limits.ts` enforce these limits. The shared
budget is set in `src/server/db/policy.ts`.

| Operation              | Limit                                                                                   |
| ---------------------- | --------------------------------------------------------------------------------------- |
| Sign-in email          | 30 seconds between emails to an address                                                 |
| Email-change email     | One minute between emails to an address                                                 |
| Email requests         | Ten per address per hour and ten per IP per hour                                        |
| Shared delivery budget | 200 emails per day and 3,000 per 32 days, shared with notification mail                 |
| Code verification      | Three attempts per code, ten submissions per address per hour, and 30 per IP per minute |

## Application persistence

Form definitions live in `src/data/application.ts`. `/api/v1/account/profile`
handles both the first submission and later profile edits.

- A new application requires `codeOfConductAccepted: true`. The rules version and
  time are saved with the profile in one transaction and never change afterwards.
- Profile edits cannot change the referral, motivation, or acknowledgement, even if
  a client sends them.

Never guess missing answers on older profiles. See
[older profiles](https://github.com/After-Hours-Outreach-Initiative/afterhoursoutreach.ca/blob/main/src/server/db/README.md#older-profiles).

## Organizer access

Organizers manage approvals, active status, and roles at `/volunteers`. Role changes
take effect on the person's next request without signing them out. Full profile
views are logged before answers are returned.

The first organizer of a local or preview database must sign in and submit their
application. A developer then runs one of these once, which signs them out:

```sh
pnpm organizer:bootstrap --local --email verified@example.org
pnpm organizer:bootstrap --preview --email verified@example.org
```

It cannot target production. Use the [Operations dashboard](/implementation/operations-dashboard/#users-and-approvals) there.
