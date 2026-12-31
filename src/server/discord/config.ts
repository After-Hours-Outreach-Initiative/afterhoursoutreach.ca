import { developmentBuild } from "../build-env";
import { RequestError } from "../http";

// Secrets are optional until Discord is configured; email sign-in is independent.
export type DiscordBindings = Pick<
  Env,
  | "DB"
  | "APP_ENV"
  | "DISCORD_CLIENT_ID"
  | "DISCORD_GUILD_ID"
  | "DISCORD_NEW_VOLUNTEER_ROLE_ID"
  | "DISCORD_VOLUNTEER_ROLE_ID"
  | "DISCORD_ORGANIZER_ROLE_ID"
  | "DISCORD_MEDIC_ROLE_ID"
> & {
  DISCORD_LINKING: string;
  DISCORD_CLIENT_SECRET?: string;
  DISCORD_BOT_TOKEN?: string;
  DISCORD_TOKEN_ENCRYPTION_KEY?: string;
};

export const snowflake = /^[0-9]{17,20}$/;
export const discordCallbackPath = "/api/v1/account/discord/callback";
export const discordCron = "* * * * *";

export function discordConfigured(env: DiscordBindings) {
  const roles = Object.values(managedRoles(env));
  return (
    env.APP_ENV !== "preview" &&
    snowflake.test(env.DISCORD_CLIENT_ID) &&
    snowflake.test(env.DISCORD_GUILD_ID) &&
    roles.every((id) => snowflake.test(id) && id !== env.DISCORD_GUILD_ID) &&
    new Set(roles).size === roles.length &&
    Boolean(
      env.DISCORD_CLIENT_SECRET &&
      env.DISCORD_BOT_TOKEN &&
      /^[A-Za-z0-9+/]{43}=$/.test(env.DISCORD_TOKEN_ENCRYPTION_KEY ?? ""),
    )
  );
}

/** Linking and nicknames start once the New Volunteer role exists. Until then
 * only role sync for already linked accounts runs. */
export function discordLaunched(env: DiscordBindings) {
  return discordConfigured(env) && Boolean(env.DISCORD_NEW_VOLUNTEER_ROLE_ID);
}

/** Local development simulates Discord, so it needs no configuration. */
const linkingAvailable = (env: DiscordBindings) =>
  env.APP_ENV !== "preview" && (developmentBuild() || discordLaunched(env));

/** Whether this person is offered Connect Discord. */
export function canLinkDiscord(env: DiscordBindings, organizer: boolean) {
  return (
    linkingAvailable(env) && (organizer || env.DISCORD_LINKING === "everyone")
  );
}

/** Whether new applicants must connect Discord before review and approval.
 * This never affects people who are already approved. */
export function discordRequiredForReview(env: DiscordBindings) {
  return linkingAvailable(env) && env.DISCORD_LINKING === "everyone";
}

export function requireDiscordLinking(
  env: DiscordBindings,
  organizer: boolean,
) {
  if (!discordLaunched(env) || !canLinkDiscord(env, organizer))
    throw new RequestError(503, "Discord connection is coming soon.");
}

export interface ManagedRoles {
  volunteer: string;
  organizer: string;
  medic: string;
  newVolunteer?: string;
}

export function managedRoles(env: DiscordBindings): ManagedRoles {
  return {
    ...(env.DISCORD_NEW_VOLUNTEER_ROLE_ID
      ? { newVolunteer: env.DISCORD_NEW_VOLUNTEER_ROLE_ID }
      : {}),
    volunteer: env.DISCORD_VOLUNTEER_ROLE_ID,
    organizer: env.DISCORD_ORGANIZER_ROLE_ID,
    medic: env.DISCORD_MEDIC_ROLE_ID,
  };
}
