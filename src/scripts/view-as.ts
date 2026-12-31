/** Save who to view the website as, then load it fresh as that viewer. */
document.addEventListener("submit", async (event) => {
  const form = event.target;
  if (
    !(form instanceof HTMLFormElement) ||
    !form.matches("[data-view-as-form]")
  )
    return;
  event.preventDefault();
  if (form.dataset.submitting) return;
  form.dataset.submitting = "true";
  const button = event.submitter;
  const view =
    button instanceof HTMLButtonElement && button.name === "view"
      ? button.value
      : "";
  const message = form.querySelector<HTMLElement>("[data-form-message]")!;
  message.hidden = true;
  try {
    const response = await fetch(form.action, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ view: view || null }),
    });
    if (!response.ok) {
      const result = (await response.json().catch(() => ({}))) as {
        message?: string;
      };
      throw new Error(result.message);
    }
    // A full load, so no page fetched for the previous view is reused.
    const target = new URL(
      form.dataset.destination || location.href,
      location.href,
    );
    if (target.origin !== location.origin || target.href === location.href)
      location.reload();
    else location.assign(target.href);
  } catch (error) {
    message.textContent =
      (error instanceof Error && error.message) ||
      "The view could not be changed. Please try again.";
    message.hidden = false;
    delete form.dataset.submitting;
  }
});
