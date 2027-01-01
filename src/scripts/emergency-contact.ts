import type { EmergencyContact } from "../server/db/patrol-leads";

const requests = new WeakMap<HTMLDialogElement, AbortController>();

function clear(dialog: HTMLDialogElement) {
  requests.get(dialog)?.abort();
  requests.delete(dialog);
  dialog.querySelector<HTMLElement>("[data-contact-details]")!.hidden = true;
  for (const field of dialog.querySelectorAll("[data-contact-field]"))
    field.textContent = "";
  const phone = dialog.querySelector<HTMLAnchorElement>(
    "[data-contact-phone]",
  )!;
  phone.textContent = "";
  phone.removeAttribute("href");
}

/** Load one contact when asked. Closing the dialog removes it from the page. */
export async function openEmergencyContact(button: HTMLElement) {
  const dialog = document.getElementById(button.dataset.emergencyDialog ?? "");
  if (!(dialog instanceof HTMLDialogElement) || dialog.open) return;
  clear(dialog);
  const controller = new AbortController();
  requests.set(dialog, controller);
  dialog.addEventListener("close", () => clear(dialog), { once: true });
  const message = dialog.querySelector<HTMLElement>("[data-contact-message]")!;
  message.setAttribute("role", "status");
  message.textContent = "Loading…";
  message.hidden = false;
  dialog.showModal();
  try {
    const response = await fetch("/api/v1/events/emergency-contact", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: button.dataset.emergencyContact }),
      signal: controller.signal,
    });
    const result: { contact?: EmergencyContact; message?: string } =
      await response.json();
    if (controller.signal.aborted) return;
    if (!response.ok || !result.contact)
      throw new Error(
        result.message || "The emergency contact could not be loaded.",
      );
    const { contact } = result;
    for (const key of ["volunteer", "name", "relationship"] as const)
      dialog.querySelector(`[data-contact-field="${key}"]`)!.textContent =
        contact[key];
    const phone = dialog.querySelector<HTMLAnchorElement>(
      "[data-contact-phone]",
    )!;
    phone.textContent = contact.phone;
    phone.href = `tel:${contact.phone.replace(/[^\d+]/g, "")}`;
    dialog.querySelector<HTMLElement>("[data-contact-details]")!.hidden = false;
    message.hidden = true;
  } catch (error) {
    if (controller.signal.aborted) return;
    message.setAttribute("role", "alert");
    message.textContent =
      error instanceof Error && !(error instanceof TypeError)
        ? error.message
        : "The emergency contact could not be loaded. Check your connection and try again.";
  }
}
