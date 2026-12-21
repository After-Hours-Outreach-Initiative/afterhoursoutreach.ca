import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { accountContext, requireOrganizer } from "@/server/db/access";
import { markApplicationViewed } from "@/server/db/volunteers";
import { forwardCookies } from "@/server/auth";
import { readJson, errorResponse, RequestError } from "@/server/http";
export const prerender = false;
export const POST: APIRoute = async ({ request }) => {
  try {
    const { actor, headers } = await accountContext(env, request, true);
    requireOrganizer(actor);
    const input = z
      .strictObject({
        id: z.string().min(1).max(200),
        version: z.int().nonnegative(),
      })
      .safeParse(await readJson(request));
    if (!input.success) throw new RequestError(400, "Check the application.");
    const viewedAt = await markApplicationViewed(
      env.DB,
      actor,
      input.data.id,
      input.data.version,
    );
    const response = Response.json(
      { viewedAt },
      { headers: { "Cache-Control": "no-store" } },
    );
    forwardCookies(headers, response.headers);
    return response;
  } catch (error) {
    return errorResponse(error);
  }
};
