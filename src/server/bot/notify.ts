import { waitUntil } from "cloudflare:workers";
import { developmentBuild } from "../build-env";
import type { BotSync } from "./contract";

export interface BotBindings {
  /** Absent in previews, local development, and before the bot is deployed. */
  DISCORD_BOT?: object; // A BotSync service binding, which Env cannot type.
}

/** Tell the Discord bot that something shown in the patrol channel may have
 * changed. Never delays or fails the change: the bot also checks every minute. */
export function notifyPatrolBot({
  APP_ENV,
  DISCORD_BOT: bot,
}: BotBindings & Pick<Env, "APP_ENV">) {
  if (!bot || APP_ENV === "preview" || developmentBuild()) return;
  waitUntil(
    (async () => {
      try {
        await (bot as BotSync).patrolsChanged();
      } catch {
        console.error(JSON.stringify({ event: "patrol_bot_notify_failed" }));
      }
    })(),
  );
}
