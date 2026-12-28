---
title: Discord
description: Bot setup, account linking, role synchronization, and recovery.
---

Implements the [Discord specification](/specification/discord/).

**Connecting is paused.** The website hides the connection step, account setting, and
reminders, and it is not needed for review. The integration code, roles, and scheduled
sync remain. The paused code is commented out beside the note "Discord connection is
temporarily disabled".

## Bot and server setup

1. Create a **new, private application and bot** in the Discord Developer Portal. Do not
   reuse another bot or a personal token.
2. Install it in the server with **Manage Roles** and **Create Instant Invite** (needed
   to add members). Do not grant Administrator, Kick Members, Ban Members, or access to
   messages. If the server requires 2FA, the bot's owner needs it too.
3. Place the bot's highest role above the Volunteer, Organizer, and Medic roles. Those
   must be three ordinary roles that no other integration assigns. Check their channel
   permissions.
4. Set these IDs in `wrangler.jsonc` as strings. They are not secret:

   | Variable                    | Value                |
   | --------------------------- | -------------------- |
   | `DISCORD_CLIENT_ID`         | The application's ID |
   | `DISCORD_GUILD_ID`          | Server ID            |
   | `DISCORD_VOLUNTEER_ROLE_ID` | Volunteer role ID    |
   | `DISCORD_ORGANIZER_ROLE_ID` | Organizer role ID    |
   | `DISCORD_MEDIC_ROLE_ID`     | Medic role ID        |

5. Register the exact redirect URI,
   `https://afterhoursoutreach.ca/api/v1/account/discord/callback`. A bot for local
   testing needs its own local URI.
6. Set these secrets on the Worker. **Never** put them in `wrangler.jsonc`, code, docs,
   command arguments, logs, or chat:

   | Secret                         | Purpose                                                        |
   | ------------------------------ | -------------------------------------------------------------- |
   | `DISCORD_CLIENT_SECRET`        | Completes a person's authorization                             |
   | `DISCORD_BOT_TOKEN`            | Signs the bot in                                               |
   | `DISCORD_TOKEN_ENCRYPTION_KEY` | Base64-encoded random 32 bytes, from `openssl rand -base64 32` |

   Keep the encryption key in the organization's secret manager. Changing it while
   people are still joining means they must authorize again.

With any ID or secret missing, Discord turns itself off and email sign-in still works.
Previews never connect, whatever is configured, because they share a database. Do not
turn the connection step back on until the bot, IDs, secrets, and privacy notice are
ready.

## Synchronization

`discord_link` holds each person's link and doubles as the queue of role changes.
Database triggers add to it whenever eligibility changes.

- A job runs every minute. Each linked person is also checked hourly, which repairs
  roles changed by hand and notices people who left.
- Only one run works at a time, and it reads current eligibility before each change.
- It adds and removes single roles, and never touches others.
- It pauses for as long as Discord's rate limits ask, and for an hour after a permission
  error.
- Required role removals never expire.

For a persistent backlog or a `bot_permissions` error, check the server, installation,
credentials, role order, and permissions. Look only at user IDs, statuses, error codes,
and times, never tokens. **Do not clear stuck work by deleting links.** Changing a role
or server ID needs a plan to remove the old roles first.

## Security

- Authorization uses PKCE and a single-use state tied to the account, session, and
  browser. Signing out or switching accounts cancels it.
- The person's access token is encrypted, used once to join the server, then erased.
  Refresh tokens are not stored.
- The database refuses to change which Discord account a link points to.

## Account recovery

Use this to correct a link or withdraw consent. First confirm who is asking through a
contact channel you already have.

1. Deactivate the website account or revoke its application approval, and wait until
   all three roles are gone. If Discord is unavailable, keep the link and wait.
2. Check the member's roles in Discord yourself, then remove the link record and any
   pending authorization. Record the request and action privately. Do not kick the
   member or remove other roles.
3. For a correction, have the volunteer connect the right account again. Never edit
   `discord_id` or match accounts by email. Restore their access if appropriate.
4. For withdrawn consent, explain how it affects participation and which records are
   kept.
