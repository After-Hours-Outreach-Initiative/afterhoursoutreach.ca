import { applicationFields } from "./application";

export type AuditKind = "person" | "event" | "series";

export interface AuditCursor {
  createdAt: number;
  kind: AuditKind;
  id: string;
}

export function auditCursor(value: string | null): AuditCursor | undefined {
  if (!value || value.length > 1000) return;
  try {
    const cursor = JSON.parse(value);
    if (
      Number.isSafeInteger(cursor.createdAt) &&
      cursor.createdAt >= 0 &&
      ["person", "event", "series"].includes(cursor.kind) &&
      typeof cursor.id === "string" &&
      cursor.id.length > 0 &&
      cursor.id.length <= 300
    )
      return { createdAt: cursor.createdAt, kind: cursor.kind, id: cursor.id };
  } catch {
    // A malformed or outdated link starts at the latest history.
  }
}

export interface AuditFilters {
  /** User ids of the people who made the change; empty matches everyone. */
  users: string[];
  /** `kind:action` keys from {@link auditActions}; empty matches every action. */
  actions: string[];
}

const maxFilterValues = 100;

export function auditFilters(params: URLSearchParams): AuditFilters {
  const unique = (values: string[]) =>
    [...new Set(values)].slice(0, maxFilterValues);
  return {
    users: unique(
      params.getAll("user").filter((user) => user && user.length <= 300),
    ),
    actions: unique(
      params.getAll("action").filter((action) => auditActionsByKey.has(action)),
    ),
  };
}

export function auditLogUrl(
  filters: AuditFilters = { users: [], actions: [] },
  cursor?: AuditCursor,
) {
  const params = new URLSearchParams();
  for (const user of filters.users) params.append("user", user);
  for (const action of filters.actions) params.append("action", action);
  if (cursor) params.set("before", JSON.stringify(cursor));
  const query = params.toString();
  return `/audit-log${query ? `?${query}` : ""}`;
}

export type AuditTone = "create" | "update" | "remove" | "view";

export interface AuditAction {
  kind: AuditKind;
  action: string;
  label: string;
  tone: AuditTone;
  /** Sentence text around the subject, following the actor's name. */
  sentence: [before: string, after: string];
  /** Wording when people changed their own account. */
  selfSentence?: string;
}

const entry = (
  kind: AuditKind,
  action: string,
  label: string,
  tone: AuditTone,
  sentence: string | [string, string],
  selfSentence?: string,
): AuditAction => ({
  kind,
  action,
  label,
  tone,
  sentence: typeof sentence === "string" ? [sentence, ""] : sentence,
  selfSentence,
});

/** Every action the audit tables record, in the order the filter lists them. */
export const auditActions: AuditAction[] = [
  entry(
    "person",
    "profile_viewed",
    "Viewed profile",
    "view",
    "viewed the profile of",
  ),
  entry(
    "person",
    "profile_updated",
    "Updated profile",
    "update",
    "updated the profile of",
    "updated their profile",
  ),
  entry(
    "person",
    "approval_changed",
    "Changed approval",
    "update",
    "changed approval for",
  ),
  entry(
    "person",
    "application_rejected",
    "Rejected application",
    "remove",
    "rejected the application from",
  ),
  entry(
    "person",
    "role_changed",
    "Changed account role",
    "update",
    "changed the account role of",
    "changed their account role",
  ),
  entry(
    "person",
    "active_changed",
    "Changed account activity",
    "update",
    "changed account activity for",
  ),
  entry(
    "person",
    "emergency_contact_viewed",
    "Viewed emergency contact",
    "view",
    "viewed the emergency contact of",
  ),
  entry("event", "created", "Created event", "create", "created"),
  entry(
    "event",
    "series_occurrence_created",
    "Created recurring event",
    "create",
    ["scheduled", "from its recurring event"],
  ),
  entry("event", "updated", "Updated event", "update", "updated"),
  entry(
    "event",
    "series_updated",
    "Updated event from recurring event",
    "update",
    ["updated", "from its recurring event"],
  ),
  entry("event", "cancelled", "Cancelled event", "remove", "cancelled"),
  entry("event", "restored", "Restored event", "create", "restored"),
  entry(
    "event",
    "kits_recorded",
    "Recorded naloxone kits",
    "update",
    "recorded naloxone kits for",
  ),
  entry(
    "event",
    "team_lead_changed",
    "Changed team lead",
    "update",
    "changed the team lead for",
  ),
  entry(
    "event",
    "attendance_recorded",
    "Recorded attendance",
    "update",
    "recorded attendance for",
  ),
  entry("event", "deleted", "Removed event", "remove", "removed"),
  entry(
    "event",
    "signup_joined",
    "Registered for event",
    "create",
    "registered for",
  ),
  entry(
    "event",
    "signup_cancelled",
    "Unregistered from event",
    "remove",
    "unregistered from",
  ),
  entry(
    "event",
    "signup_manually_edited",
    "Edited event attendee",
    "update",
    "edited an attendee on",
  ),
  entry(
    "event",
    "signup_manually_added",
    "Added event attendee",
    "create",
    "added attendees to",
  ),
  entry(
    "event",
    "signup_moved",
    "Moved event attendee",
    "update",
    "moved an attendee from",
  ),
  entry(
    "event",
    "signup_removed",
    "Removed event attendee",
    "remove",
    "removed an attendee from",
  ),
  entry("series", "created", "Created recurring event", "create", "created"),
  entry("series", "updated", "Updated recurring event", "update", "updated"),
  entry(
    "series",
    "updated_future",
    "Updated future patrols",
    "update",
    "updated future patrols in",
  ),
  entry("series", "stopped", "Stopped recurring event", "remove", "stopped"),
  entry("series", "deleted", "Removed recurring event", "remove", "removed"),
];

export const auditActionKey = (kind: AuditKind, action: string) =>
  `${kind}:${action}`;

const auditActionsByKey = new Map(
  auditActions.map((item) => [auditActionKey(item.kind, item.action), item]),
);

export function auditAction(kind: AuditKind, action: string): AuditAction {
  return (
    auditActionsByKey.get(auditActionKey(kind, action)) ??
    entry(kind, action, humanize(action), "update", [
      `recorded ${humanize(action).toLowerCase()} for`,
      "",
    ])
  );
}

export const auditActionLabel = (kind: AuditKind, action: string) =>
  auditAction(kind, action).label;

const vancouver = (options: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Vancouver",
    ...options,
  });

/** Days since the epoch for the Vancouver calendar date of an instant. */
function vancouverDay(instant: number) {
  const parts = Object.fromEntries(
    vancouver({ year: "numeric", month: "numeric", day: "numeric" })
      .formatToParts(new Date(instant))
      .map(({ type, value }) => [type, Number(value)]),
  );
  return Date.UTC(parts.year, parts.month - 1, parts.day) / 86_400_000;
}

/** Vancouver time relative to today, such as "Yesterday at 2:46 PM". */
export function formatAuditTime(instant: number, now = Date.now()) {
  const date = new Date(instant);
  const days = vancouverDay(now) - vancouverDay(instant);
  const time = vancouver({
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
  if (days === 0) return `Today at ${time}`;
  if (days === 1) return `Yesterday at ${time}`;
  if (days > 1 && days < 7)
    return `Last ${vancouver({ weekday: "long" }).format(date)} at ${time}`;
  const sameYear =
    vancouver({ year: "numeric" }).format(date) ===
    vancouver({ year: "numeric" }).format(new Date(now));
  return `${vancouver({
    month: "short",
    day: "numeric",
    year: sameYear ? undefined : "numeric",
  }).format(date)} at ${time}`;
}

/** Applicants open in application review; approved volunteers in their profile. */
export function auditProfileUrl(
  id: string,
  applicationApproved: boolean,
  returnTo: string,
) {
  return `/${applicationApproved ? "volunteers" : "applications"}/${encodeURIComponent(id)}?returnTo=${encodeURIComponent(returnTo)}`;
}

const fieldLabels: Record<string, string> = {
  ...Object.fromEntries(
    applicationFields.map(({ name, label }) => [name, label]),
  ),
  startsAt: "Start time",
  includesOrientation: "Event type",
  title: "Event title",
  endTime: "End time",
  meetingPoint: "Meeting point",
  meetingPointUrl: "Map link",
  spots: "Capacity",
  minMedicSpots: "Reserved medic places",
  minNewVolunteerSpots: "Reserved new volunteer places",
  maxNewVolunteers: "New volunteer limit",
  unregisterMinutes: "Registration deadline",
  open: "Registration open",
  hidden: "Hidden from volunteers",
  cancelledAt: "Cancellation",
  applicationApproved: "Application approval",
  registrationApproved: "Application approval",
  patrolApproved: "New volunteer status",
  naloxoneCompletedAt: "Naloxone course completion",
  discordConnected: "Discord connection",
  discordAccount: "Discord account",
  active: "Account active",
  role: "Account role",
  director: "Director role",
  developer: "Developer role",
  teamLead: "Team lead",
  operations: "Operations role",
  attended: "Attendance",
  localTime: "Local start time",
  firstDate: "First patrol date",
  endDate: "Last patrol date",
  intervalWeeks: "Repeat interval",
  effectiveDate: "Changes effective from",
  stoppedFrom: "Stopped from",
  seriesEndDate: "Last patrol date",
  seriesSchedule: "Repeat schedule",
  seriesTemplate: "Series details",
  seriesId: "Recurring event",
  occurrenceDate: "Patrol date",
  kitsStart: "Naloxone kits before",
  kitsLeft: "Naloxone kits after",
};

function humanize(value: string) {
  const words = value.replace(/([a-z])([A-Z])/g, "$1 $2").replaceAll("_", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function auditFieldLabels(json: string | null): string[] {
  if (!json) return [];
  try {
    const fields: unknown = JSON.parse(json);
    if (!Array.isArray(fields)) return [];
    return fields
      .filter(
        (field): field is string =>
          typeof field === "string" && /^[a-z][a-zA-Z0-9_]{0,99}$/.test(field),
      )
      .map((field) => fieldLabels[field] ?? humanize(field));
  } catch {
    return [];
  }
}
