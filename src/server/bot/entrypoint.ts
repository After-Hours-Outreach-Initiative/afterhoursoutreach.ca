import { WorkerEntrypoint } from "cloudflare:workers";
import type { BotApi as Contract } from "./contract";
import { changeSignupFromDiscord, loadPatrolChannel } from "./patrols";

const patrolIdLimit = 200;
const discordId = /^[0-9]{17,20}$/;

/** Private RPC for the Discord bot. It has no public address: only a Worker in
 * this Cloudflare account with a service binding can call it. */
export class BotApi extends WorkerEntrypoint<Env> implements Contract {
  /** Previews share one database and must never be connected to Discord. */
  #requireProduction() {
    if (this.env.APP_ENV === "preview")
      throw new Error("The Discord bot is not available in previews.");
  }

  async getChannel() {
    this.#requireProduction();
    return this.#run("get_channel", () => loadPatrolChannel(this.env));
  }

  async join(patrolId: string, discordUserId: string) {
    return this.#change(patrolId, discordUserId, "join");
  }

  async leave(patrolId: string, discordUserId: string) {
    return this.#change(patrolId, discordUserId, "leave");
  }

  async #change(
    patrolId: string,
    discordUserId: string,
    action: "join" | "leave",
  ) {
    this.#requireProduction();
    if (
      typeof patrolId !== "string" ||
      !patrolId ||
      patrolId.length > patrolIdLimit ||
      typeof discordUserId !== "string" ||
      !discordId.test(discordUserId)
    )
      throw new Error("Invalid request.");
    return this.#run(action, () =>
      changeSignupFromDiscord(this.env, patrolId, discordUserId, action),
    );
  }

  async #run<T>(action: string, work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch {
      // Database errors can include private values, so never pass them on.
      console.error(JSON.stringify({ event: "bot_api_failed", action }));
      throw new Error("The website could not complete this request.");
    }
  }
}
