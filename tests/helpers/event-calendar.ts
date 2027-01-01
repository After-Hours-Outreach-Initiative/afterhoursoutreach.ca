import { expect, type Page } from "@playwright/test";

/** A date link in the calendar. Late in a month every sample event can be in
 * the next one, so move there when the current month has none. */
export async function calendarEventLink(page: Page) {
  const calendar = page.locator("[data-event-calendar]");
  const next = calendar.locator('[data-calendar-step="next"]');
  // Scripts reveal the month buttons, and handle date taps from then on.
  await expect(next).toBeVisible();
  const links = calendar.locator("[data-calendar-event]");
  if ((await links.count()) === 0) {
    await next.click();
    await expect(links).not.toHaveCount(0);
    // Let the month finish sliding in, so the link is where it will be tapped.
    await expect
      .poll(() =>
        calendar
          .locator("[data-calendar-days]")
          .evaluate((days) => days.getAnimations().length),
      )
      .toBe(0);
  }
  const id = (await links.last().getAttribute("data-calendar-event"))!;
  return {
    id,
    link: calendar.locator(`[data-calendar-event="${id}"]`),
  };
}
