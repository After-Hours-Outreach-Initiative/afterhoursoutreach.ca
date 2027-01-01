import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { forwardCookies } from "@/server/auth";
import { accountContext } from "@/server/db/access";
import { takeRateLimit } from "@/server/db/rate-limits";
import { setVestInterest } from "@/server/db/vests";
import { errorResponse, readJson, RequestError } from "@/server/http";

export const prerender = false;
export const POST: APIRoute = async ({ request }) => {
  try {
    const { actor, headers } = await accountContext(env, request, true);
    if (!actor) throw new RequestError(401, "Sign in to continue.");
    await takeRateLimit(
      env.DB,
      env.BETTER_AUTH_SECRET,
      `vest-user:${actor.id}`,
      20,
      60_000,
    );
    const response = Response.json(
      await setVestInterest(env.DB, actor, await readJson(request, 1024)),
      { headers: { "Cache-Control": "no-store" } },
    );
    forwardCookies(headers, response.headers);
    return response;
  } catch (error) {
    return errorResponse(error);
  }
};
