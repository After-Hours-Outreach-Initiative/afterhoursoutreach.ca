import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forwardCookies } from "@/server/auth";
import { accountContext } from "@/server/db/access";
import { viewEmergencyContact } from "@/server/db/patrol-leads";
import { takeRateLimit } from "@/server/db/rate-limits";
import { errorResponse, readJson, RequestError } from "@/server/http";

export const prerender = false;
/** A POST because every view is recorded. */
export const POST: APIRoute = async ({ request }) => {
  try {
    const { actor, headers } = await accountContext(env, request, true);
    if (!actor) throw new RequestError(401, "Sign in to continue.");
    const parsed = z
      .strictObject({ id: z.string().min(1).max(200) })
      .safeParse(await readJson(request));
    if (!parsed.success) throw new RequestError(400, "Choose a volunteer.");
    await takeRateLimit(
      env.DB,
      env.BETTER_AUTH_SECRET,
      `emergency-contact:${actor.id}`,
      30,
      60_000,
    );
    const response = Response.json(
      { contact: await viewEmergencyContact(env.DB, actor, parsed.data.id) },
      { headers: { "Cache-Control": "no-store" } },
    );
    forwardCookies(headers, response.headers);
    return response;
  } catch (error) {
    return errorResponse(error);
  }
};
