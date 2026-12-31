/**
 * The RPC contract between the website and the Discord bot (`ahoi-bot`).
 *
 * This file is identical in both repos: `src/server/bot/contract.ts` in the
 * website, which implements `BotApi`, and `src/contract.ts` in the bot. The two
 * deploy separately, so only make additive changes: new fields optional, with
 * bot support shipped before the website relies on it.
 */

/**
 * - open: accepting sign-ups, including just after the start
 * - scheduled: upcoming, but sign-ups are not open
 * - started: in progress, past the sign-up cutoff
 * - previous: the most recently ended patrol
 * - cancelled: called off, before its original start
 */
export type PatrolState =
  "open" | "scheduled" | "started" | "previous" | "cancelled";

export type HeldGroup = "medics" | "new_volunteers";

export interface PatrolPerson {
  /** Display name, such as "Vince C.". Nothing else about them is shared. */
  name: string;
  medic: boolean;
}

export interface ChannelPatrol {
  id: string;
  title: string;
  /** ISO 8601. */
  startsAt: string;
  endsAt: string;
  location: string;
  /** Event page on the website. */
  url: string;
  state: PatrolState;
  signedUp: number;
  spots: number;
  medics: { signedUp: number; min: number };
  newVolunteers: { signedUp: number; max: number };
  /** Groups the only remaining spots are saved for. Empty when anyone fits, or
   * when the patrol is full. */
  heldFor: HeldGroup[];
  /** The roster in sign-up order. Empty once cancelled. */
  people: PatrolPerson[];
}

export interface PatrolChannel {
  /**
   * Every post that should exist, oldest patrol first. Cancelled patrols are
   * listed until their original start: the bot marks the ones it already
   * posted and never posts the others.
   */
  patrols: ChannelPatrol[];
}

/** What a reply says about the patrol. Always current, never from the post. */
export type PatrolSummary = Omit<ChannelPatrol, "people">;

/**
 * `message` is a reason written for the member. `url` is where they can fix the
 * problem, such as linking Discord or signing in.
 */
export interface SignupResult {
  status:
    | "joined"
    | "already_joined"
    | "full"
    | "new_volunteers_full"
    | "held"
    | "left"
    | "not_joined"
    /** Past the cutoff, cancelled, ended or not open yet. */
    | "closed"
    | "not_found"
    | "not_linked"
    | "sign_in_required"
    /** Inactive, not approved, or refused for another stated reason. */
    | "not_allowed";
  patrol?: PatrolSummary;
  message?: string;
  url?: string;
}

/** Methods the website exposes to the bot. Not a general admin API. */
export interface BotApi {
  /** Throws rather than returning an empty channel when it can't be read. */
  getChannel(): Promise<PatrolChannel>;
  join(patrolId: string, discordUserId: string): Promise<SignupResult>;
  leave(patrolId: string, discordUserId: string): Promise<SignupResult>;
}

/** Methods the bot exposes to the website. */
export interface BotSync {
  /** Something shown in the patrol channel may have changed. */
  patrolsChanged(): Promise<void>;
}
