import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { z } from "zod";
import { forwardCookies } from "@/server/auth";
import { accountContext, requireOrganizer } from "@/server/db/access";
import { resolveEventViewer, viewAsCookie } from "@/server/events/view-as";
import { errorResponse, readJson, RequestError } from "@/server/http";

export const prerender = false;
/** Choose who to view the website as, or null for the organizer's own view. */
export const POST: APIRoute = async ({ request }) => {
  try {
    const { actor, headers } = await accountContext(env, request, true);
    requireOrganizer(actor);
    const parsed = z
      .object({ view: z.string().min(1).max(200).nullable() })
      .safeParse(await readJson(request, 1024));
    if (!parsed.success)
      throw new RequestError(400, "Choose who to view the website as.");
    const { view } = parsed.data;
    // Refuse unknown types and volunteers before remembering them.
    await resolveEventViewer(env.DB, actor, view);
    const response = Response.json(
      { ok: true },
      { headers: { "Cache-Control": "no-store" } },
    );
    forwardCookies(headers, response.headers);
    response.headers.append(
      "Set-Cookie",
      viewAsCookie(actor, view, request.url),
    );
    return response;
  } catch (error) {
    return errorResponse(error);
  }
};
