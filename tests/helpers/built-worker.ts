import { readFileSync, renameSync, writeFileSync } from "node:fs";

/** A copy of the built Worker config without some bindings. Written beside the
 * original so its relative paths still resolve, and moved into place because
 * test files run in parallel. */
function without(
  name: string,
  bindings: string[],
  configPath = "dist/server/wrangler.json",
) {
  const config = JSON.parse(readFileSync(configPath, "utf8"));
  for (const binding of bindings) delete config[binding];
  const path = configPath.replace(/\.json$/, `.${name}.json`);
  writeFileSync(`${path}.${process.pid}`, JSON.stringify(config));
  renameSync(`${path}.${process.pid}`, path);
  return path;
}

/** The built Worker without the Discord bot, which the harness cannot start
 * without. `bot-api.test.ts` covers the binding with a stand-in. */
export const builtWorker = (configPath?: string) =>
  without("without-bot", ["services"], configPath);

/** Also without email, as in an unconfigured deployment. */
export const withoutEmail = () =>
  without("without-email", ["services", "send_email"]);
