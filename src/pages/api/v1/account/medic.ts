import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { accountContext, requireVolunteer } from "@/server/db/access";
import { reviewMedic, reviewSchema } from "@/server/db/medic-review";
import { readJson, RequestError, errorResponse } from "@/server/http";
import { takeRateLimit } from "@/server/db/rate-limits";
import { actionEmailResult } from "@/server/events/notifications";
import { forwardCookies } from "@/server/auth";
export const prerender = false;
export const POST: APIRoute = async ({ request }) => {
  try {
    const { actor, headers, bindings } = await accountContext(
      env,
      request,
      true,
    );
    requireVolunteer(actor);
    await takeRateLimit(
      env.DB,
      env.BETTER_AUTH_SECRET,
      "medic:" + actor.id,
      20,
      60000,
    );
    const input = reviewSchema.safeParse(await readJson(request));
    if (!input.success)
      throw new RequestError(400, "Check your decision and feedback.");
    const result = await reviewMedic(env.DB, actor, input.data);
    const response = Response.json(
      await actionEmailResult(
        bindings,
        result,
        input.data.decision !== "pending",
      ),
      { headers: { "Cache-Control": "no-store" } },
    );
    forwardCookies(headers, response.headers);
    return response;
  } catch (error) {
    return errorResponse(error);
  }
};
