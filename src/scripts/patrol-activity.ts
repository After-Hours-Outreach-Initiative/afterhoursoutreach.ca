// The first unread change may arrive after the page has already loaded.
export async function readPatrolActivity(details: HTMLDetailsElement) {
  if (!details.open || details.dataset.saving || details.dataset.read) return;
  details.dataset.saving = "true";
  const error = details.querySelector("p")!;
  error.hidden = true;
  const ids = Array.from(
    details.querySelectorAll<HTMLElement>("[data-change-id]"),
    (row) => row.dataset.changeId,
  );
  try {
    while (ids.length) {
      const response = await fetch("/api/v1/events/activity", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventId: details.dataset.patrolChanges,
          ids: ids.splice(0, 200),
        }),
        keepalive: true,
      });
      if (!response.ok) throw Error();
    }
    details.dataset.read = "true";
    details.querySelector("summary span")?.remove();
  } catch {
    error.hidden = false;
  } finally {
    delete details.dataset.saving;
  }
}
