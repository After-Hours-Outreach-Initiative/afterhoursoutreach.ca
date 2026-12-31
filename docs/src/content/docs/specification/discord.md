---
title: Discord
description: Consented account linking, verified server membership, and managed-role rules.
---

Discord connects a website account to the After Hours Outreach community server.
Email remains the sign-in method. Discord roles follow website eligibility;
assigning a role in Discord does not grant website access.

Bot setup, OAuth mechanics, synchronization, and recovery procedures live in
[Discord implementation](/implementation/discord/).

## Connection workflow

`DISCORD_LINKING` decides who is offered the connection: `organizers` for the
pilot, then `everyone`. Only `everyone` makes connecting a step before review.

New applicants submit the application form, confirm Naloxone 101 completion,
connect Discord, then await organizer review.

1. The applicant consents on the website and in Discord to identity access and
   joining the After Hours Outreach server.
2. The website links the authorized Discord identity.
3. Full server membership must be verified before the application step completes.
   A successful link alone is insufficient.
4. If the server requires Membership Screening, the person accepts the rules in
   Discord. Role assignment must not bypass screening.

Existing submitted profiles are exempt from the linking requirement. Website
access never depends on Discord, including for people approved before linking
opened. They may connect from **Account settings**,
under **Discord**, without supplying invented historical course-completion dates.
Unsubmitted accounts become new applicants when they submit.

## Identity and consent

- One Discord identity can belong to only one website account.
- **Use a different Discord account** replaces the linked identity after fresh
  consent. Managed roles leave the old account and move to the new one. An
  identity already linked to someone else is refused.
- Linking does not merge accounts by email or provide Discord sign-in.
- Consent covers joining for that authorization attempt. Leaving the server does
  not authorize automatic rejoining later; reconnecting requires fresh consent
  for the same identity.
- Consent withdrawal requires an authorized process that preserves pending role-removal obligations. See
  [Security and account recovery](/implementation/discord/#security-and-account-recovery).

## Managed roles

All roles require a submitted profile, an **active, application-approved**
website account, a link, and verified full Discord membership.

| Role          | Additional requirement                            |
| ------------- | ------------------------------------------------- |
| New Volunteer | First patrol not ended yet                        |
| Volunteer     | First patrol ended, or marked as OG               |
| Organizer     | Website organizer status                          |
| Medic         | Medic team selected and no longer a new volunteer |

Someone has exactly one of New Volunteer and Volunteer, and the next is added before
the other is removed. Organizer status does not
bypass active-account or application-approval requirements for Discord.
Certification expiry is not an additional Discord-role eligibility condition.
Patrol bookings do not change role eligibility; a first patrol ending can.

Deactivation or revoked application approval removes all managed roles.
Reactivation, restored approval, team edits, and website role changes reconcile
the roles to current eligibility. Manually changing a managed role in Discord
does not override these rules; synchronization corrects drift.

Approved, linked members get their volunteer display name, such as "Vince C.", as
their server nickname. Changes made in Discord are corrected. Discord does not let
a bot rename the server owner.

Unrelated roles, channels, messages, and server membership are preserved.
The integration never kicks or bans a member.

## Patrol channel

The [Discord bot](https://github.com/After-Hours-Outreach-Initiative/ahoi-bot)
posts the next three patrols, the previous one, and cancellations in the volunteer
channel. Posts show display names, medic marks, and counts. Linked members join and
leave with buttons, under the same rules and limits as the website. The volunteer
cutoff applies to organizers on Discord too.

## Connection status

The application tracker, account settings, and authorized organizer review show
connection and synchronization status. Linked identity, verified membership,
and synchronized roles are distinct milestones. Pending and failed work remains
visible so the person or organizer can follow up.
