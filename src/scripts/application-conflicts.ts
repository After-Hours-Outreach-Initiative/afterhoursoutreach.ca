import type { ApplicationDraftAnswers } from "../data/application-draft";
import {
  differingAnswers,
  renderAnswerConflict,
  type AnswerSource,
} from "./answer-conflicts";

type Field = keyof ApplicationDraftAnswers;
type Choose = (fields: Field[], source: AnswerSource) => void;

export function initApplicationConflicts(form: HTMLFormElement) {
  const anchors = new Map(
    [...form.querySelectorAll<HTMLElement>("[data-error]")].map((anchor) => [
      anchor.dataset.error!,
      anchor,
    ]),
  );
  const panels = new Map<
    Field,
    {
      panel: HTMLElement;
      fields: Field[];
      snapshot: string;
      controls: HTMLElement[];
    }
  >();
  let onChoose: Choose;
  const describe = (control: HTMLElement, id: string, described: boolean) => {
    const ids = (control.getAttribute("aria-describedby") ?? "")
      .split(/\s+/)
      .filter(Boolean);
    if (ids.includes(id) === described) return;
    if (described) ids.push(id);
    else ids.splice(ids.indexOf(id), 1);
    if (ids.length) control.setAttribute("aria-describedby", ids.join(" "));
    else control.removeAttribute("aria-describedby");
  };
  const controlsFor = (field: Field) => {
    const date = anchors.get(field)?.closest<HTMLElement>("[data-date-input]");
    return [
      ...(date ?? form).querySelectorAll<HTMLElement>(
        date ? 'input:not([type="hidden"])' : `[name="${field}"]`,
      ),
    ];
  };
  return (
    groups: Field[][],
    local: ApplicationDraftAnswers,
    latest: ApplicationDraftAnswers,
    choose: Choose,
  ) => {
    onChoose = choose;
    for (const anchor of anchors.values())
      delete anchor.dataset.draftConflicted;
    const active = new Set<Field>();
    for (const fields of groups) {
      const differing = differingAnswers(fields, local, latest);
      // Related answers are chosen together, so they share one prompt beside the
      // first that differs.
      const first = differing.find((field) => anchors.has(field)) ?? fields[0];
      for (const field of fields) {
        const anchor = anchors.get(field);
        if (!anchor) continue;
        // Related fields remain one resolution unit, including fields in another
        // section or currently hidden behind a conditional choice.
        anchor.dataset.draftConflicted = "true";
        // Typing the account value is not itself an explicit resolution. Keep a
        // choice reachable until reconciliation or the user's choice clears it.
        if (field !== first) continue;
        active.add(field);
        let entry = panels.get(field);
        if (!entry) {
          const panel = document.createElement("div");
          panel.id = `${form.id}-conflict-${field}`;
          panel.dataset.draftConflict = field;
          panel.className = "volunteer-wide";
          entry = { panel, fields, snapshot: "", controls: [] };
          panels.set(field, entry);
        }
        entry.fields = fields;
        const controls = differing.flatMap(controlsFor);
        for (const control of entry.controls)
          if (!controls.includes(control))
            describe(control, entry.panel.id, false);
        for (const control of controls) describe(control, entry.panel.id, true);
        entry.controls = controls;
        // Keep controls reachable even when the differing answer is inactive
        // (e.g. retained Medic details while this page has Medic unchecked).
        let placement = anchor;
        for (
          let parent = anchor.parentElement;
          parent && !parent.matches(".volunteer-application-section");
          parent = parent.parentElement
        )
          if (parent.hidden || parent.inert) placement = parent;
        let next = placement.nextElementSibling;
        while (
          next?.hasAttribute("data-draft-conflict") &&
          next !== entry.panel
        )
          next = next.nextElementSibling;
        if (next !== entry.panel)
          placement.insertAdjacentElement("afterend", entry.panel);
        const snapshot = JSON.stringify(
          fields.map((name) => [name, local[name], latest[name]]),
        );
        if (entry.snapshot === snapshot) continue;
        entry.snapshot = snapshot;
        const current = entry;
        entry.panel.replaceChildren(
          renderAnswerConflict(fields, local, latest, (source) => {
            const focused = current.panel.contains(document.activeElement);
            onChoose(current.fields, source);
            if (!focused || current.panel.isConnected) return;
            const next = [
              ...form.querySelectorAll<HTMLButtonElement>(
                "[data-draft-conflict] button",
              ),
              ...current.controls,
            ].find((control) => !control.closest("[hidden], [inert]"));
            next?.focus();
          }),
        );
      }
    }
    for (const [field, { panel, controls }] of panels) {
      if (active.has(field)) continue;
      panel.remove();
      for (const control of controls) describe(control, panel.id, false);
      panels.delete(field);
    }
    form.dispatchEvent(new Event("application-draft-conflicts-changed"));
  };
}
