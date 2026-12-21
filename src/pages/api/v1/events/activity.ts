import type { APIRoute } from "astro";
import { env } from "cloudflare:workers";
import { forwardCookies } from "@/server/auth";
import { accountContext, requireOrganizer } from "@/server/db/access";
import { patrolActivity } from "@/server/db/events";
import { errorResponse, RequestError } from "@/server/http";

export const prerender = false;
const handle: APIRoute = async ({ request, url }) => {
  try {
    const { actor, headers } = await accountContext(env, request);
    requireOrganizer(actor);
    let seen: string | undefined;
    if (request.method === "POST") {
      if (request.headers.get("Origin") !== url.origin)
        throw new RequestError(403, "Invalid origin.");
      seen = url.searchParams.get("seen") ?? "";
      if (!/^[0-9a-f-]{36}$/i.test(seen))
        throw new RequestError(400, "Invalid activity.");
    }
    const activity = await patrolActivity(env.DB, actor, seen);
    const response = Response.json(
      { activity },
      { headers: { "Cache-Control": "no-store" } },
    );
    forwardCookies(headers, response.headers);
    return response;
  } catch (error) {
    return errorResponse(error);
  }
};
export const GET = handle;
export const POST = handle;
