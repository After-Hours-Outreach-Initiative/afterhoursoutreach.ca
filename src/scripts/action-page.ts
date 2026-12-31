// Refresh server-rendered fragments after a successful write, without navigating
// or touching unrelated forms. The normal page still checks session and access.
export const savedRefreshError =
  "Your change was saved, but the view could not be updated. Refresh the page to see it.";

export async function loadActionPage(
  url: string = location.href,
  signal?: AbortSignal,
) {
  try {
    const response = await fetch(url, {
      credentials: "same-origin",
      cache: "no-store",
      signal,
    });
    if (response.redirected) {
      const next = new URL(response.url);
      // A session that ended elsewhere redirects to sign-in. That is an auth
      // navigation, not a routine action refresh.
      if (
        next.origin === location.origin &&
        next.pathname === "/volunteer/sign-in"
      )
        location.assign(next.href);
      // Portal refreshes may follow a new canonical route after completion or
      // approval changes. The event browser synchronizes its URL and navigation.
      const previous = new URL(url, location.origin);
      const portalRedirect =
        next.origin === location.origin &&
        /^\/(?:events|volunteer)\/?$/.test(previous.pathname) &&
        /^\/(?:events|volunteer)\/?$/.test(next.pathname) &&
        previous.pathname !== next.pathname;
      if (!portalRedirect) throw new Error("Unexpected redirect");
    }
    if (response.status === 401 || response.status === 403)
      location.assign("/events");
    if (!response.ok) throw new Error("Refresh failed");
    const page = new DOMParser().parseFromString(
      await response.text(),
      "text/html",
    );
    // /volunteer rewrites to sign-in with HTTP 200 after a session expires.
    // Navigate instead of leaving stale private content behind on a failed refresh.
    if (page.querySelector("[data-email-request]")) {
      const signIn = new URL("/volunteer/sign-in", location.origin);
      signIn.searchParams.set("returnTo", location.pathname + location.search);
      location.assign(signIn.href);
      throw new Error("Sign-in required");
    }
    // Another tab started or stopped viewing as someone else. Load that view
    // whole instead of mixing its content into this one.
    if (page.body.dataset.viewAs !== document.body.dataset.viewAs) {
      location.reload();
      throw new Error("The view changed");
    }
    syncHeaderApplications(page);
    return page;
  } catch {
    throw new Error(savedRefreshError);
  }
}

/** Adopt the server count after decisions without replacing menu listeners. */
export function syncHeaderApplications(page: Document) {
  const selector = "[data-header-applications] [data-volunteer-nav-label]";
  const next = page.querySelector(selector);
  if (!next) return;
  for (const label of document.querySelectorAll(selector))
    label.replaceChildren(
      ...[...next.childNodes].map((node) => document.importNode(node, true)),
    );
}

export function actionFragment(page: Document, selector: string) {
  const fragment = page.querySelector<HTMLElement>(selector);
  if (!fragment) throw new Error(savedRefreshError);
  return document.importNode(fragment, true);
}
