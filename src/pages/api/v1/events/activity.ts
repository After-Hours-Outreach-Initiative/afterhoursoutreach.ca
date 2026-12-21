import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { forwardCookies } from "@/server/auth";
import { accountContext, requireOrganizer } from "@/server/db/access";
import { z } from "zod";
import { readPatrolChanges } from "@/server/db/events";
import { errorResponse, readJson, RequestError } from "@/server/http";

export const prerender = false;
export const POST: APIRoute = async ({ request, url }) => {
  try {
    const { actor, headers } = await accountContext(env, request);
    requireOrganizer(actor);
    if (request.headers.get("Origin") !== url.origin)
      throw new RequestError(403, "Invalid origin.");
    const parsed = z
      .strictObject({
        eventId: z.string().min(1).max(200),
        ids: z.array(z.uuid()).min(1).max(200),
      })
      .safeParse(await readJson(request));
    if (!parsed.success) throw new RequestError(400, "Invalid activity.");
    await readPatrolChanges(
      env.DB,
      actor,
      parsed.data.eventId,
      parsed.data.ids,
    );
    const response = Response.json(
      { ok: true },
      { headers: { "Cache-Control": "no-store" } },
    );
    forwardCookies(headers, response.headers);
    return response;
  } catch (error) {
    return errorResponse(error);
  }
};
