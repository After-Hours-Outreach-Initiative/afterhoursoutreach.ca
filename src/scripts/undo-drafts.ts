const storageKey = "aho:undo-drafts:v1";
/** Longer than any undo timer, so a draft never leaves before its change. */
const keepMs = 10 * 60_000;

/** A form as its organizer entered it. */
export interface UndoDraft {
  formId: string;
  values: [string, string][];
}

/** Event edits waiting for their undo timer, kept for this tab only. Phones
 * often reload a page or leave it for another tab of the app dock meanwhile,
 * which drops what the page itself remembers. */
function stored(): Record<string, UndoDraft & { savedAt: number }> {
  try {
    const drafts = JSON.parse(sessionStorage.getItem(storageKey) ?? "{}");
    return Object.fromEntries(
      Object.entries<UndoDraft & { savedAt: number }>(drafts).filter(
        ([, draft]) => draft.savedAt > Date.now() - keepMs,
      ),
    );
  } catch {
    // Browser storage can be blocked, unavailable or contain invalid JSON.
    return {};
  }
}

function store(drafts: ReturnType<typeof stored>) {
  try {
    if (Object.keys(drafts).length)
      sessionStorage.setItem(storageKey, JSON.stringify(drafts));
    else sessionStorage.removeItem(storageKey);
  } catch {
    // Undo still works without its form.
  }
}

export const storedUndoDraft = (id: string): UndoDraft | undefined =>
  stored()[id];

export const storeUndoDraft = (id: string, draft: UndoDraft) =>
  store({ ...stored(), [id]: { ...draft, savedAt: Date.now() } });

export function forgetUndoDraft(id: string) {
  const { [id]: _, ...rest } = stored();
  store(rest);
}
