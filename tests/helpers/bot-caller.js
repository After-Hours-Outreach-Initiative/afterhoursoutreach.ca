/** Stands in for the Discord bot in built-Worker tests: calls one method over
 * the service binding and reports what a real caller would see. */
export default {
  /**
   * @param {Request} request
   * @param {{ SITE: Record<string, (...args: unknown[]) => Promise<unknown>> }} env
   */
  async fetch(request, env) {
    const [method, ...args] = await request.json();
    try {
      return Response.json({ value: await env.SITE[method](...args) });
    } catch (error) {
      return Response.json({
        error: error instanceof Error ? error.message : "unknown",
      });
    }
  },
};
