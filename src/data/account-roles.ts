/** Roles directors tick on a volunteer's profile. Someone can have several.
 * Director and Developer both give full director access. */
export const accountRoles = {
  director: "Director",
  developer: "Developer",
  teamLead: "Team lead",
  operations: "Operations",
} as const;
export type AccountRole = keyof typeof accountRoles;
export type AccountRoles = Record<AccountRole, boolean>;
export const accountRoleKeys = Object.keys(accountRoles) as AccountRole[];

/** What each role means, shown beside its checkbox. */
export const accountRoleHelp: Record<AccountRole, string> = {
  director: "Reviews applications and manages volunteers and events.",
  developer: "Builds the website. Same access as a director.",
  teamLead:
    "Takes attendance, records kits, and sees emergency contacts on their patrols.",
  operations:
    "Helps run AHOI behind the scenes: partnerships, training, policies, and supplies.",
};

/** Stored flags. `role` alone decides access; `developerLabel` hides Director
 * unless `directorLabel` says the person is both. */
export interface StoredRoles {
  role: "volunteer" | "organizer";
  developerLabel?: number | boolean;
  directorLabel?: number | boolean;
  teamLead?: number | boolean;
  operations?: number | boolean;
}

export function heldRoles(person: StoredRoles): AccountRoles {
  const access = person.role === "organizer";
  const developer = access && Boolean(person.developerLabel);
  return {
    director: access && (!developer || Boolean(person.directorLabel)),
    developer,
    teamLead: Boolean(person.teamLead),
    operations: Boolean(person.operations),
  };
}

export const hasFullAccess = (roles: AccountRoles) =>
  roles.director || roles.developer;

export type RoleBadge = "organizer" | "developer" | "team-lead" | "operations";
/** Badges in display order. */
export function roleBadges(person: StoredRoles): RoleBadge[] {
  const roles = heldRoles(person);
  return [
    ...(roles.director ? (["organizer"] as const) : []),
    ...(roles.developer ? (["developer"] as const) : []),
    ...(roles.teamLead ? (["team-lead"] as const) : []),
    ...(roles.operations ? (["operations"] as const) : []),
  ];
}
