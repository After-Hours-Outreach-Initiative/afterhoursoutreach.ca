import {
  applicationFields,
  certificationOptions,
  experienceOptions,
  heardAboutUsOptions,
  savedTeamOptions,
  trainingOptions,
} from "./application";
import { canonicalDate, dateParts } from "./date-input";

const choices: Record<
  string,
  { label: string; options: readonly { value: string; label: string }[] }
> = {
  teams: { label: "Teams", options: savedTeamOptions },
  certifications: {
    label: "Highest medical certification or licence",
    options: certificationOptions,
  },
  training: { label: "Relevant training", options: trainingOptions },
  relevantExperience: {
    label: "Relevant experience",
    options: experienceOptions,
  },
  heardAboutUsSources: {
    label: "How you found out about us",
    options: heardAboutUsOptions,
  },
};

/** The question a saved answer belongs to, in the form's own words. */
export function answerLabel(field: string): string {
  return (
    choices[field]?.label ??
    applicationFields.find(({ name }) => name === field)?.label ??
    (field === "heardAboutUsOther" ? "Other referral details" : field)
  );
}

function dateText(value: string) {
  // Only date inputs save ISO dates or, while unfinished, a list of their parts.
  if (!/^(\d{4}-\d{2}-\d{2}|\[.*\])$/.test(value)) return;
  const parts = dateParts(value);
  if (parts.year === value) return;
  const date = canonicalDate(parts);
  if (date)
    return new Intl.DateTimeFormat("en-CA", {
      dateStyle: "long",
      timeZone: "UTC",
    }).format(new Date(`${date}T00:00:00Z`));
  return (["day", "month", "year"] as const)
    .filter((part) => parts[part])
    .map((part) => `${part} ${parts[part]}`)
    .join(", ")
    .replace(/^./, (first) => first.toUpperCase());
}

/** A saved answer as the person sees it on the form, never its stored code. */
export function answerText(field: string, value: unknown): string | string[] {
  if (Array.isArray(value))
    return value.length
      ? value.map(
          (item: string) =>
            choices[field]?.options.find((option) => option.value === item)
              ?.label ?? item,
        )
      : "None selected";
  const text = String(value ?? "").trim();
  return dateText(text) || text || "Not provided";
}
