---
title: Discord
description: Dedicated bot setup, consented account linking, authoritative role synchronization, and recovery.
---

Implements the [Discord specification](/specification/discord/), including the
[managed-role rules](/specification/discord/#managed-roles).

## Linking and membership checks

A successful OAuth callback records a linked identity. Completion requires a
separate GET of the specific server member and verified full membership;
Membership Screening cannot be bypassed by assigning a role.

The generated database baseline adds the linking requirement only to new profile
inserts. Existing submitted profiles are exempt; unsubmitted accounts/drafts
become new applicants when submitted. The application tracker, account settings,
and authorized organizer review expose separate connection, membership, and sync
states. Account status polls for two minutes and offers manual refresh; the
application page refresh reveals completed milestones.

`discordRequiredForReview` in `src/server/discord/config.ts` decides whether
connecting is an application step. Linking and nicknames stay off until every ID
and secret, including the New Volunteer role, is configured.

Eligibility changes enqueue reconciliation atomically through SQLite triggers.
Only individual role add/remove endpoints are used; unrelated roles and other
member properties are never replaced. See the specification for eligibility.

## Dedicated bot and server setup

1. Use one dedicated application and bot in the Discord Developer Portal, shared
   with `ahoi-bot`; never a personal user token. Keep it private. Its bot token
   and OAuth client credentials must belong to the same application.
2. Install it into the intended server with **Manage Roles**, **Manage
   Nicknames** and **Create Instant Invite** (required for Add Guild Member).
   `ahoi-bot` needs its own channel permissions. Do not grant Administrator, Kick
   Members, Ban Members, or message-reading permissions. This integration uses
   REST for individual members, not Gateway events or the privileged member-list
   intent. Ensure server-level 2FA requirements are satisfied by the bot owner.
3. Identify the New Volunteer, Volunteer, Organizer, and Medic roles. Place the
   bot's highest role above all four and above the members it renames. They must be distinct, ordinary editable roles, not
   `@everyone` or integration-managed roles. Review their channel permissions and
   ensure other auto-role integrations do not assign these roles.
4. Enable Developer Mode in Discord to copy IDs. Configure these **non-secret**
   variables in source `wrangler.jsonc`, preserving string values (snowflakes are
   not safe JavaScript numbers):

   | Variable                        | Value                                          |
   | ------------------------------- | ---------------------------------------------- |
   | `DISCORD_CLIENT_ID`             | Dedicated application ID                       |
   | `DISCORD_GUILD_ID`              | Server ID                                      |
   | `DISCORD_NEW_VOLUNTEER_ROLE_ID` | New Volunteer role ID; blank keeps linking off |
   | `DISCORD_VOLUNTEER_ROLE_ID`     | Volunteer role ID                              |
   | `DISCORD_ORGANIZER_ROLE_ID`     | Organizer role ID                              |
   | `DISCORD_MEDIC_ROLE_ID`         | Medic role ID                                  |
   | `DISCORD_LINKING`               | `organizers` or `everyone`                     |

5. Register the exact production OAuth redirect URI:
   `https://afterhoursoutreach.ca/api/v1/account/discord/callback`.
   Production uses the configured `AUTH_BASE_URL`; forwarded hosts cannot choose
   the callback. A separately configured local sandbox bot needs its exact local
   callback URI registered as well.

### Private secret configuration

Configure runtime secrets separately; **never** put values in `wrangler.jsonc`,
public Astro variables, documentation, commits, command arguments, logs, or chat:

| Secret                         | Purpose                                   |
| ------------------------------ | ----------------------------------------- |
| `DISCORD_CLIENT_SECRET`        | OAuth authorization-code exchange         |
| `DISCORD_BOT_TOKEN`            | Dedicated bot REST authentication         |
| `DISCORD_TOKEN_ENCRYPTION_KEY` | Base64-encoded random 32-byte AES-GCM key |

Generate the encryption key privately with a secure random generator (for example,
`openssl rand -base64 32`) and store it in the organization's secret manager.
Use interactive input or a protected file/stdin mechanism to configure secrets.
For local sandbox work use ignored `.dev.vars`, owner-only permissions, and no
production credentials. The encryption key must be consistent across retry
invocations; do not rotate it while encrypted join tokens are pending without
arranging reauthorization. Refresh tokens are not stored. The short-lived access
token is encrypted with account/Discord/server identity as authenticated data,
then erased after successful joining or membership verification, or at expiry.

Use `cf` OAuth for Cloudflare resource/secret configuration. Discover the installed
command with `cf cli search "worker secrets"`, inspect its `--help`, explicitly set
`CLOUDFLARE_ACCOUNT_ID=76222ab803494dc84947546283e1a63a`, and verify Worker
`afterhoursoutreach-ca` before making changes. Do not infer `cf` access from Wrangler
credentials. Keep the existing `pnpm build` / `pnpm deploy` migration and
framework-generated Wrangler pipeline; no tooling migration is needed.

The optional Discord configuration fails closed when IDs/secrets are missing or
invalid, and applications continue without the Discord step. Secret names are not
added to the global required-secret list so unrelated account deployments and
previews can still run without a live bot.

### Preview and local isolation

`APP_ENV=preview` disables OAuth and sync regardless of IDs or secrets. Never set
production Discord secrets in Previews Base or branch previews; their D1 is shared.
Existing sample personas model grandfathered volunteers, not invented Discord
consent. The development-only **Simulate Discord connection** shortcut stores a
fictional `local-only` server/identity with no tokens and makes no provider calls.
Set `DISCORD_LINKING="everyone"` in `.dev.vars` to try the application step.
It is excluded from hosted builds. Only use sample data in local/preview testing.

## Durable retries and monitoring

`discord_link` is a coalescing, versioned D1 outbox. Eligibility changes increment
its version and make it due immediately, in the same database transaction. A
one-minute Cron Trigger drains bounded work; successful links are also checked
hourly to repair role drift or detect departures. The callback may start an early
drain tied to Worker lifetime; durability never depends on that early attempt.

One token-owned database lease serializes the dedicated bot across invocations.
Each call renews the lease and uses a shorter HTTP timeout. Before a role write,
the persisted membership cache is invalidated so a crash or lost response forces
a fresh membership GET. The job recomputes live eligibility before every role
operation; conditional version checkpoints cannot mark newer changes as synced.
Idempotent role operations make replay safe. Unrelated roles are never sent as a
replacement list. There is no time-based expiry of required role-removal jobs.

The worker honors `Retry-After`, JSON `retry_after`, and exhausted-bucket
`X-RateLimit-Reset-After` responses. It conservatively pauses the whole dedicated
bot, persisting the cooldown across routes and isolates, rather than sleeping in
an invocation. A separate conservative burst ceiling bounds unexpected bursts;
it is not a replacement for Discord's response limits. Network/provider failures
retry with bounded backoff; bot authentication/permission failures pause for an
hour to avoid invalid-request storms. No raw provider error, token, or profile
answer is logged. Cron logs contain aggregate `discord_sync` results or a
sanitized `discord_sync_failed` event.

Inspect only user IDs, versions, attempts, error codes, next-attempt times, and
last-synced times during troubleshooting, not token ciphertext or OAuth verifiers.
Pending/failed work remains visible on account/review pages. Investigate persistent
backlog or `bot_permissions`; check the exact server, installed application,
credentials, role hierarchy, and permissions before clearing a cooldown. Do not
reset work by deleting links. A role/server ID change needs an explicit migration
plan to remove old managed roles first; links pin the server and cannot silently
move identities to another server.

Joining is never an ongoing background consent: the stored join token is used only
for that authorization attempt. Once it is erased, leaving the server produces a
missing-membership status and no automatic rejoin. Fresh **Reconnect the same
Discord account** consent can join again. OAuth exchange/identity errors require
the person to start authorization again; an authorization code is not persisted
as an indefinitely retryable credential.

## Security and account recovery

OAuth uses S256 PKCE and random state. The expiring, single-use D1 record is bound
to the initiating website account, exact session, origin and separate HttpOnly,
SameSite=Lax browser cookie. Starting again invalidates the older flow. The
callback validates Discord's issuer and rechecks live verified-email/second-factor
session authorization before storing a link. Signing out, revoking the session,
switching accounts or replaying the callback cannot attach another identity.
Uniqueness constraints resolve concurrent duplicate links. A trigger rejects an
identity change unless the old account is queued in `discord_role_removal`. Neither Discord's email nor a client-provided Discord ID
selects the linked account.

People switch accounts themselves in Account settings. The old account stays in
`discord_role_removal` until its managed roles are confirmed removed, or it is no
longer in the server; failures retry with backoff.

For consent withdrawal, verify the requester through an established contact channel:

1. Deactivate the website account (or revoke application approval) and wait until
   the managed roles are confirmed removed. If Discord is unavailable, keep the
   link and removal work pending; do not delete the retry record.
2. An authorized operator must verify the member's actual roles in Discord before
   removing the link record and any pending OAuth record. Record the request and
   action privately under the privacy retention rules. Do not kick the member or
   remove unrelated roles. Account deletion is deliberately blocked while a link
   exists, so role-removal obligations cannot disappear through a cascade.
3. Explain any effect on participation and retained decision records.

## Bot API

`BotApi` in `src/server/bot` is a private Worker entrypoint for `ahoi-bot`, reached
only through a Cloudflare service binding. It has three methods: `getChannel`,
`join` and `leave`. `src/server/bot/contract.ts` is identical in both repos; make
only additive changes. The website finds the account linked to the Discord user and
applies its normal sign-up rules. Previews refuse every call.

`notifyPatrolBot` tells the bot after a change that can affect its channel, over the
`DISCORD_BOT` binding. Failures are logged and ignored, because the bot also checks
every minute. Deploy `ahoi-bot` before a website version that has this binding.

Reference APIs: [Discord OAuth2](https://docs.discord.com/developers/topics/oauth2),
[guild members and roles](https://docs.discord.com/developers/resources/guild),
[Discord rate limits](https://docs.discord.com/developers/topics/rate-limits), and
[Workers Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/).
