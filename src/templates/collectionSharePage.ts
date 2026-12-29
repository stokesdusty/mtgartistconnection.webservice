import { escapeHtml } from './groupOrderEmails';

// The page behind a public collection's link (www.mtgartistconnection.com/c/<username>, which
// Amplify rewrites to /share/collection/<username>). Like the group order page, it serves the
// Open Graph tags Discord's crawler reads, then sends visitors on to the collection page with a
// meta refresh (inline scripts are blocked by our CSP). Everything a person typed (the
// username and bio) is escaped.

export interface CollectionShareSummary {
    username: string;
    bio: string;
    counts: { signed: number; altered: number; painted_ap: number };
    newestPhoto: { url: string; width: number; height: number; cardName: string } | null;
}

const LOGO = 'https://www.mtgartistconnection.com/logo.png';

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "4 signed cards · 1 altered card · 2 artist proofs", or a line saying there are none yet. */
export function photoCountText({ signed, altered, painted_ap }: CollectionShareSummary['counts']): string {
    const parts = [
        signed ? plural(signed, 'signed card') : '',
        altered ? plural(altered, 'altered card') : '',
        painted_ap ? plural(painted_ap, 'artist proof') : '',
    ].filter(Boolean);
    return parts.length ? parts.join(' · ') : 'No photos yet';
}

interface PageOptions {
    title: string;
    description: string;
    url: string;
    forwardUrl: string;
    linkText: string;
    image: CollectionShareSummary['newestPhoto'];
    imageAlt: string;
}

const page = ({ title, description, url, forwardUrl, linkText, image, imageAlt }: PageOptions) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${escapeHtml(title)}</title>
<meta name="robots" content="noindex">
<meta name="description" content="${escapeHtml(description)}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="MTG Artist Connection">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${escapeHtml(url)}">
${image
        ? `<meta property="og:image" content="${escapeHtml(image.url)}">
<meta property="og:image:width" content="${image.width}">
<meta property="og:image:height" content="${image.height}">
<meta property="og:image:alt" content="${escapeHtml(imageAlt)}">
<meta name="twitter:card" content="summary_large_image">`
        : `<meta property="og:image" content="${LOGO}">
<meta name="twitter:card" content="summary">`}
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(description)}">
<meta name="theme-color" content="#2d6a46">
<meta http-equiv="refresh" content="0; url=${escapeHtml(forwardUrl)}">
</head>
<body style="font-family: system-ui, sans-serif; padding: 40px 16px; text-align: center;">
<p>${escapeHtml(title)}</p>
<p><a href="${escapeHtml(forwardUrl)}">${escapeHtml(linkText)}</a></p>
</body>
</html>`;

export function collectionSharePage(collection: CollectionShareSummary, shareUrl: string, forwardUrl: string): string {
    const counts = photoCountText(collection.counts);
    return page({
        title: `${collection.username}'s collection · MTG Artist Connection`,
        description: collection.bio ? `${collection.bio} · ${counts}` : counts,
        url: shareUrl,
        forwardUrl,
        linkText: 'Open the collection',
        image: collection.newestPhoto,
        imageAlt: collection.newestPhoto ? `${collection.newestPhoto.cardName}, from ${collection.username}'s collection` : '',
    });
}

/**
 * For usernames that don't exist and collections that are off: the same page for both, so
 * it can't be used to find out which usernames exist. Still sends people on.
 */
export function unavailableCollectionPage(shareUrl: string, forwardUrl: string): string {
    return page({
        title: 'Collection · MTG Artist Connection',
        description: "This collection isn't available.",
        url: shareUrl,
        forwardUrl,
        linkText: 'Open MTG Artist Connection',
        image: null,
        imageAlt: '',
    });
}
