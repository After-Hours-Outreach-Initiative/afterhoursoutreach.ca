import { waitUntil } from "cloudflare:workers";
import { developmentBuild } from "../build-env";
import type { BotSync } from "./contract";

export interface BotBindings {
  /** Absent in previews, local development, and before the bot is deployed. */
  DISCORD_BOT?: object; // A BotSync service binding, which Env cannot type.
}

/** Tell the Discord bot that something shown in the patrol channel may have
 * changed. Never delays or fails the change: the bot also checks every minute. */
export function notifyPatrolBot({ DISCORD_BOT: bot }: BotBindings) {
  if (!bot || developmentBuild()) return;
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
