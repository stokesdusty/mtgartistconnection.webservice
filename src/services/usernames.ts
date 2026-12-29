// Rules for usernames: the public handle shown on attendee lists and, later, public
// collections. Users pick their own; it is never filled in from their name, email or
// Discord name. Stored lowercase, so the unique index also rules out case variants.

export const USERNAME_MIN_LENGTH = 3;
export const USERNAME_MAX_LENGTH = 24;
// A username can be changed at most once in this many days, so shared links and
// attendee lists stay stable and freed names can't be churned.
export const USERNAME_CHANGE_COOLDOWN_DAYS = 30;

const DAY_MS = 24 * 60 * 60 * 1000;

const USERNAME_PATTERN = /^[a-z0-9_]+$/;

// Names that could pass for the site, its staff or Wizards. Compared after removing
// underscores and trailing digits, so admin_, ad_min and admin2 are caught too.
const RESERVED_USERNAMES = new Set([
    'admin', 'administrator', 'root', 'system', 'support', 'help', 'helpdesk', 'contact',
    'moderator', 'mod', 'mods', 'staff', 'team', 'official', 'owner', 'security',
    'wizards', 'wizardsofthecoast', 'wotc', 'mtg', 'magic', 'magicthegathering',
    'mtgartistconnection', 'mtgac', 'artistconnection',
    'null', 'undefined', 'me', 'you', 'everyone', 'anonymous', 'deleted',
]);

// Reserved anywhere in the name, e.g. site_admin or mtgartistconnection_help.
const RESERVED_FRAGMENTS = ['admin', 'moderator', 'mtgartistconnection', 'wizardsofthecoast'];

/** True if the (already lowercased) name is reserved or could pass for staff. */
export function isReservedUsername(username: string): boolean {
    const squashed = username.replace(/_/g, '');
    const stem = squashed.replace(/\d+$/, '');
    if (RESERVED_USERNAMES.has(squashed) || RESERVED_USERNAMES.has(stem)) return true;
    return RESERVED_FRAGMENTS.some((fragment) => squashed.includes(fragment));
}

/** Trims, lowercases and checks a username. Throws an Error with a user-facing message. */
export function cleanUsername(raw: string | null | undefined): string {
    const username = (raw ?? '').trim().toLowerCase();
    if (username.length < USERNAME_MIN_LENGTH || username.length > USERNAME_MAX_LENGTH) {
        throw new Error(`Usernames must be ${USERNAME_MIN_LENGTH}-${USERNAME_MAX_LENGTH} characters.`);
    }
    if (!USERNAME_PATTERN.test(username)) {
        throw new Error('Usernames can only use letters, numbers and underscores.');
    }
    if (isReservedUsername(username)) throw new Error("That username isn't available.");
    return username;
}

/**
 * When the user may next change their username, given when they last changed it.
 * Null means they can change it now. Picking a first username (at signup or later)
 * doesn't record a change, so the first change, e.g. fixing a typo, is never blocked.
 */
export function usernameChangeableAt(lastChangedAt: Date | null | undefined, now: Date = new Date()): Date | null {
    if (!lastChangedAt) return null;
    const next = new Date(new Date(lastChangedAt).getTime() + USERNAME_CHANGE_COOLDOWN_DAYS * DAY_MS);
    return next.getTime() > now.getTime() ? next : null;
}

/** The latest last-change time that still allows a change now. */
export function usernameChangeCutoff(now: Date = new Date()): Date {
    return new Date(now.getTime() - USERNAME_CHANGE_COOLDOWN_DAYS * DAY_MS);
}

/**
 * The refusal shown while a change isn't allowed yet. Names the first whole UTC day
 * on which a change works, so "again on" is never too early.
 */
export function usernameCooldownMessage(changeableAt: Date): string {
    const firstFullDay = new Date(Math.ceil(changeableAt.getTime() / DAY_MS) * DAY_MS);
    const day = firstFullDay.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    return `You can change your username once every ${USERNAME_CHANGE_COOLDOWN_DAYS} days. You can change it again on ${day}.`;
}
