import { personDisplayName, type PersonName } from "./person-name";

export const signInDestination = "/volunteer";

export interface AccountNavigation {
  signedIn: boolean;
  name: string;
  greetingName: string;
  email: string;
  organizer: boolean;
  eventAccess: boolean;
  readyApplicationCount: number;
  /** Who an organizer is viewing the website as; the rest describes that view. */
  viewAs?: string;
}

export function accountGreeting(answers?: PersonName | null, name?: string) {
  return personDisplayName(answers, name, "Account");
}
