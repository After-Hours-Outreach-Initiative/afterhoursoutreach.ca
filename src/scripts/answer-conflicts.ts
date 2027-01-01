import { sameAnswer } from "../data/answer-merge";
import { answerLabel, answerText } from "../data/answer-text";

export type AnswerSource = "local" | "account";

/** Related answers that differ; an unresolved group always shows at least one. */
export function differingAnswers<T extends object>(
  fields: (keyof T & string)[],
  local: T,
  latest: T,
) {
  const differing = fields.filter(
    (field) => !sameAnswer(local[field], latest[field]),
  );
  return differing.length ? differing : fields.slice(0, 1);
}

/** One choice between two versions of an answer, or of a group of related answers. */
export function renderAnswerConflict<T extends object>(
  fields: (keyof T & string)[],
  local: T,
  latest: T,
  choose: (source: AnswerSource) => void,
) {
  const shown = differingAnswers(fields, local, latest);
  const single = shown.length === 1;
  const names = shown.map(answerLabel).join(", ");
  const section = document.createElement("div");
  section.className = "volunteer-answer-conflict";
  section.setAttribute("role", "group");
  section.setAttribute("aria-label", `Conflicting answers for ${names}`);
  const heading = document.createElement("p");
  heading.className = "volunteer-answer-conflict-heading";
  heading.textContent = single
    ? `${names}: choose which answer to keep`
    : "Choose which answers to keep";
  const versions = document.createElement("div");
  versions.className = "volunteer-answer-versions";
  for (const [source, answers, place] of [
    ["local", local, "On this page"],
    ["account", latest, "Saved on another device"],
  ] as const) {
    const version = document.createElement("div");
    const title = document.createElement("p");
    title.className = "volunteer-answer-version-title";
    title.textContent = place;
    const list = document.createElement("dl");
    for (const field of shown) {
      const row = document.createElement("div");
      const label = document.createElement("dt");
      label.textContent = answerLabel(field);
      // The heading already names a single answer.
      if (single) label.className = "sr-only";
      const value = document.createElement("dd");
      const text = answerText(field, answers[field]);
      if (Array.isArray(text)) {
        const items = document.createElement("ul");
        for (const item of text) {
          const entry = document.createElement("li");
          entry.textContent = item;
          items.appendChild(entry);
        }
        value.appendChild(items);
      } else value.textContent = text;
      row.appendChild(label);
      row.appendChild(value);
      list.appendChild(row);
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "btn btn-quiet";
    button.textContent = "Keep this";
    button.setAttribute(
      "aria-label",
      `Keep this: ${names}, ${place.toLowerCase()}`,
    );
    button.addEventListener("click", () => choose(source));
    for (const part of [title, list, button]) version.appendChild(part);
    versions.appendChild(version);
  }
  section.appendChild(heading);
  section.appendChild(versions);
  return section;
}
