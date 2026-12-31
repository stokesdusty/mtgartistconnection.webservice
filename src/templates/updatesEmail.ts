import { SITE_URL } from './siteUrl';
import { fonts, palette } from './emailLayout';
import { escapeHtml } from './groupOrderEmails';
import type { DescribedNotification } from '../services/notifications';

// The daily updates email: artist changes, signing events near you and new artists, in one
// compact email. Each reader gets only the sections their settings ask for. Tables and inline
// styles throughout, since that's what email clients reliably render.

export interface ArtistUpdate {
    artistName: string;
    changes: any[]; // ArtistChange documents
}

export interface EventUpdate {
    eventName: string;
    city: string;
    state: string;
    startDate: Date;
    endDate: Date;
    url?: string;
    artists?: string[];
    changeType?: 'new_event' | 'artist_added';
    artistsAdded?: string[];
}

/** Likes and comments on the reader's own collection, and their username for links to it. */
export interface CollectionActivity {
    items: DescribedNotification[];
    username: string | null;
}

export interface UpdatesEmailInput {
    activity?: CollectionActivity | null;
    /** Artist changes, and whether the reader gets every artist or only those they follow. */
    artists?: { allArtists: boolean; list: ArtistUpdate[] } | null;
    events?: EventUpdate[] | null;
    newArtists?: string[] | null;
    /** The reader's own links: everything, and each section on its own. */
    unsubscribe: { all: string; activity?: string; artists?: string; events?: string; newArtists?: string };
    /** For "Updated Dec 30" in the header. */
    date?: Date;
}

/** Long days stay well under Gmail's ~102 KB clipping. */
export const SECTION_LIMITS = { activity: 20, artists: 25, events: 20, newArtists: 40 };

export const LOGO_URL = `${SITE_URL}/logo.png`;

const FIELD_LABELS: Record<string, string> = {
    name: 'name', email: 'email', instagram: 'Instagram', facebook: 'Facebook', twitter: 'Twitter',
    bluesky: 'Bluesky', youtube: 'YouTube', artstation: 'ArtStation', patreon: 'Patreon', location: 'location',
    url: 'website', signing: 'signing status', signingComment: 'signing note', haveSignature: 'signature example',
    signatureExamples: 'new signature example', artistProofs: 'artist proofs', filename: 'image',
    mountainmage: 'Mountain Mage', markssignatureservice: "Mark's Signature Service", omalink: 'OMA link',
    inprnt: 'INPRNT', artistNote: 'note from the artist',
};

const esc = (value: unknown) => escapeHtml(String(value ?? ''));
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const artistUrl = (name: string) => `${SITE_URL}/artist/${encodeURIComponent(name)}`;

/** "Feb 1, 2027", "Feb 1 – 3, 2027", "Jan 30 – Feb 2, 2027". */
export function dateRange(start: Date, end: Date): string {
    const s = new Date(start);
    const e = new Date(end);
    const md = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const year = e.getUTCFullYear();
    if (s.toISOString().slice(0, 10) === e.toISOString().slice(0, 10)) return `${md(s)}, ${year}`;
    if (s.getUTCMonth() === e.getUTCMonth() && s.getUTCFullYear() === e.getUTCFullYear()) return `${md(s)} – ${e.getUTCDate()}, ${year}`;
    return `${md(s)} – ${md(e)}, ${year}`;
}

const link = (href: string, label: string, color: string = palette.accentText) =>
    `<a href="${esc(href)}" style="color: ${color}; text-decoration: none; font-weight: 600;">${label}</a>`;

const tag = (text: string, tone: 'accent' | 'warn' = 'accent') => {
    const [fg, bg] = tone === 'accent' ? [palette.accentText, palette.glow] : [palette.warn, palette.warnBg];
    return `<span style="display: inline-block; padding: 1px 6px; border-radius: 5px; background-color: ${bg}; color: ${fg}; font-family: ${fonts.mono}; font-size: 10px; font-weight: 600; letter-spacing: 0.08em; text-transform: uppercase; vertical-align: 1px;">${text}</span>`;
};

/** A section: a header row (label, count, "Stop these") and its rows in one bordered card. */
function section(title: string, count: string, stopUrl: string | undefined, rows: string[], more?: string): string {
    const stop = stopUrl ? `<a href="${esc(stopUrl)}" style="color: ${palette.faint}; font-size: 12px; text-decoration: underline;">Stop these</a>` : '';
    const body = rows.map((row, i) => `
        <tr><td style="padding: 12px 16px;${i > 0 ? ` border-top: 1px solid ${palette.line};` : ''}">${row}</td></tr>`).join('');
    return `
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top: 22px;">
        <tr>
          <td style="padding: 0 4px 8px; font-family: ${fonts.mono}; font-size: 11px; font-weight: 600; letter-spacing: 0.14em; text-transform: uppercase; color: ${palette.accentText};">
            ${title} <span style="color: ${palette.faint}; font-weight: 400;">&middot; ${count}</span>
          </td>
          <td align="right" style="padding: 0 4px 8px;">${stop}</td>
        </tr>
        <tr>
          <td colspan="2" style="background-color: ${palette.surface}; border: 1px solid ${palette.line}; border-radius: 12px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${body}</table>
          </td>
        </tr>
        ${more ? `<tr><td colspan="2" style="padding: 8px 4px 0; font-size: 13px; color: ${palette.muted};">${more}</td></tr>` : ''}
      </table>`;
}

const rowTitle = (html: string) => `<div style="font-size: 15px; line-height: 1.35; font-weight: 600; color: ${palette.fg};">${html}</div>`;
const rowLine = (html: string) => `<div style="margin-top: 3px; font-size: 13px; line-height: 1.5; color: ${palette.muted};">${html}</div>`;

function artistRow({ artistName, changes }: ArtistUpdate): string {
    const lines: string[] = [];
    for (const e of changes.filter((c) => c.changeType === 'added_to_event')) {
        const when = e.eventStartDate && e.eventEndDate ? ` &middot; ${dateRange(e.eventStartDate, e.eventEndDate)}` : '';
        lines.push(`${tag('Event')} ${esc(e.eventName)}${e.eventLocation ? `, ${esc(e.eventLocation)}` : ''}${when}`);
    }
    for (const a of changes.filter((c) => c.changeType === 'news_article')) {
        lines.push(`${tag('News')} ${esc(a.newsArticleTitle || 'New article')}`);
    }
    const fields = [...new Set(changes.filter((c) => c.changeType === 'update').flatMap((c) => c.fieldsChanged ?? []))] as string[];
    if (fields.length) lines.push(`${tag('Updated', 'warn')} ${esc(fields.map((f) => FIELD_LABELS[f] ?? f).join(', '))}`);
    return rowTitle(link(artistUrl(artistName), esc(artistName), palette.fg)) + lines.map(rowLine).join('');
}

function eventRow(event: EventUpdate): string {
    const added = new Set(event.artistsAdded ?? []);
    const label = event.changeType === 'artist_added' && added.size
        ? tag(added.size === 1 ? 'Artist added' : `${added.size} artists added`, 'warn')
        : tag('New event');
    const title = event.url ? link(event.url, esc(event.eventName), palette.fg) : esc(event.eventName);
    const artists = (event.artists ?? []).map((a) =>
        added.has(a) ? `<strong style="color: ${palette.fg};">${esc(a)}</strong>` : esc(a));
    return `${rowTitle(`${title} ${label}`)}
        ${rowLine(`${esc(event.city)}, ${esc(event.state)} &middot; ${dateRange(event.startDate, event.endDate)}`)}
        ${artists.length ? rowLine(`With ${artists.join(', ')}`) : ''}`;
}

function newArtistsRow(names: string[]): string {
    return `<div style="font-size: 14px; line-height: 2;">${names.map((n) =>
        `<a href="${esc(artistUrl(n))}" style="display: inline-block; margin: 0 6px 0 0; padding: 2px 10px; border: 1px solid ${palette.line}; border-radius: 999px; background-color: ${palette.bg}; color: ${palette.fg}; font-size: 13px; font-weight: 500; line-height: 1.6; text-decoration: none;">${esc(n)}</a>`).join('')}</div>`;
}

/** "bob_cards", "bob_cards and carol_cards", "bob_cards, carol_cards and 3 others". */
export function whoDidIt(actors: string[], actorCount: number): string {
    const named = actors.slice(0, 2);
    const others = Math.max(actorCount - named.length, 0);
    if (named.length === 0) return others === 1 ? 'Someone' : `${others} people`;
    if (others === 0) return named.length === 1 ? named[0] : `${named[0]} and ${named[1]}`;
    const rest = `${others} ${others === 1 ? 'other' : 'others'}`;
    return named.length === 1 ? `${named[0]} and ${rest}` : `${named[0]}, ${named[1]} and ${rest}`;
}

/** Where a notification goes on the site: the photo, the collection's comments, or the list. */
export function activityLink(n: DescribedNotification, username: string | null): string {
    if (!username) return `${SITE_URL}/notifications`;
    const page = `${SITE_URL}/u/${encodeURIComponent(username)}`;
    if (n.photoId) return `${page}?photo=${encodeURIComponent(n.photoId)}`;
    return n.type === 'collection_comment' ? `${page}#comments` : page;
}

function activityRow(n: DescribedNotification, username: string | null): string {
    const liked = n.type === 'collection_like';
    const what = n.photoId ? (n.cardName ? `your photo of ${esc(n.cardName)}` : 'your photo') : 'your collection';
    return rowTitle(`${tag(liked ? 'Like' : 'Comment', liked ? 'accent' : 'warn')} ${link(activityLink(n, username), `${esc(whoDidIt(n.actors, n.actorCount))} ${liked ? 'liked' : 'commented on'} ${what}`, palette.fg)}`);
}

const moreLink = (n: number, href: string, what: string) => n > 0 ? `And ${plural(n, what)} more. ${link(href, 'See them on the site &rarr;')}` : undefined;

/** The parts of the summary line and subject, in section order. */
function summaryParts({ activity, artists, events, newArtists }: UpdatesEmailInput): string[] {
    const parts: string[] = [];
    if (activity?.items.length) parts.push(`${activity.items.length} new on your collection`);
    if (artists?.list.length) parts.push(plural(artists.list.length, 'artist update'));
    if (events?.length) parts.push(`${plural(events.length, 'event')} near you`);
    if (newArtists?.length) parts.push(plural(newArtists.length, 'new artist'));
    return parts;
}

export function updatesSubject(input: UpdatesEmailInput): string {
    return `Your MTG Artist Connection update: ${summaryParts(input).join(', ')}`;
}

export function generateUpdatesEmail(input: UpdatesEmailInput): string {
    const { activity, artists, events, newArtists, unsubscribe } = input;
    const sections: string[] = [];

    // Their own collection first: it's the most personal.
    if (activity?.items.length) {
        const shown = activity.items.slice(0, SECTION_LIMITS.activity);
        const extra = activity.items.length - shown.length;
        sections.push(section(
            'Your collection',
            plural(activity.items.length, 'notification'),
            unsubscribe.activity,
            shown.map((n) => activityRow(n, activity.username)),
            extra > 0 ? `And ${extra} more. ${link(`${SITE_URL}/notifications`, 'See all your notifications &rarr;')}` : undefined,
        ));
    }

    if (artists?.list.length) {
        const shown = artists.list.slice(0, SECTION_LIMITS.artists);
        sections.push(section(
            artists.allArtists ? 'Artist updates' : 'Artists you follow',
            plural(artists.list.length, 'artist'),
            unsubscribe.artists,
            shown.map(artistRow),
            moreLink(artists.list.length - shown.length, `${SITE_URL}/`, 'artist'),
        ));
    }
    if (events?.length) {
        const shown = events.slice(0, SECTION_LIMITS.events);
        sections.push(section(
            'Signing events near you',
            plural(events.length, 'event'),
            unsubscribe.events,
            shown.map(eventRow),
            moreLink(events.length - shown.length, `${SITE_URL}/calendar`, 'event'),
        ));
    }
    if (newArtists?.length) {
        const shown = newArtists.slice(0, SECTION_LIMITS.newArtists);
        sections.push(section(
            'New on the site',
            plural(newArtists.length, 'artist'),
            unsubscribe.newArtists,
            [newArtistsRow(shown)],
            moreLink(newArtists.length - shown.length, `${SITE_URL}/`, 'artist'),
        ));
    }

    const summary = summaryParts(input).join(' &middot; ');
    const date = (input.date ?? new Date()).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });

    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="light">
  <meta name="supported-color-schemes" content="light">
  <title>Your MTG Artist Connection update</title>
</head>
<body style="margin: 0; padding: 0; background-color: ${palette.bg}; font-family: ${fonts.sans}; color: ${palette.fg}; -webkit-font-smoothing: antialiased;">
  <div style="display: none; max-height: 0; overflow: hidden; opacity: 0; color: transparent;">${summary}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: ${palette.bg};">
    <tr>
      <td align="center" style="padding: 24px 12px 32px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width: 600px;">
          <tr>
            <td style="padding: 4px 4px 16px; border-bottom: 1px solid ${palette.lineStrong};">
              <a href="${SITE_URL}" style="text-decoration: none;">
                <img src="${LOGO_URL}" width="260" height="18" alt="MTG Artist Connection" style="display: block; width: 260px; max-width: 70%; height: auto; border: 0; color: ${palette.accentText}; font-family: ${fonts.mono}; font-size: 14px; font-weight: 600;">
              </a>
            </td>
          </tr>
          <tr>
            <td style="padding: 16px 4px 0;">
              <div style="font-size: 22px; line-height: 1.25; font-weight: 600; letter-spacing: -0.02em; color: ${palette.fg};">Your update for ${date}</div>
              <div style="margin-top: 4px; font-size: 14px; color: ${palette.muted};">${summary}</div>
            </td>
          </tr>
          <tr><td>${sections.join('')}</td></tr>
          <tr>
            <td style="padding: 28px 8px 0; text-align: center; font-size: 12px; line-height: 1.7; color: ${palette.faint};">
              You're getting this because you have an MTG Artist Connection account. Turn off any of these in Settings or with the links above.<br>
              <a href="${esc(unsubscribe.all)}" style="color: ${palette.muted}; text-decoration: underline;">Unsubscribe from all updates</a>
              &nbsp;&middot;&nbsp;
              <a href="${SITE_URL}/settings" style="color: ${palette.muted}; text-decoration: underline;">Email settings</a>
              &nbsp;&middot;&nbsp;
              <a href="${SITE_URL}/following" style="color: ${palette.muted}; text-decoration: underline;">Artists and states you follow</a>
              <br>&copy; ${new Date().getFullYear()} MTG Artist Connection
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
