import { collectionSharePage, photoCountText, unavailableCollectionPage } from './collectionSharePage';

describe('photoCountText', () => {
    it('lists the kinds there are, in the singular when there is one', () => {
        expect(photoCountText({ signed: 1, altered: 0, painted_ap: 0 })).toBe('1 signed card');
        expect(photoCountText({ signed: 3, altered: 1, painted_ap: 2 })).toBe('3 signed cards · 1 altered card · 2 artist proofs');
        expect(photoCountText({ signed: 0, altered: 0, painted_ap: 0 })).toBe('No photos yet');
    });
});

describe('collectionSharePage', () => {
    const collection = {
        username: 'alice_cards',
        bio: 'Tom & Jerry\'s "cards" <b>here</b>',
        counts: { signed: 2, altered: 0, painted_ap: 0 },
        newestPhoto: { url: 'https://cdn.test/collection-photos/a.jpg', width: 1400, height: 1000, cardName: '<Sol Ring>' },
    };

    it('escapes everything people typed', () => {
        const html = collectionSharePage(collection, 'https://site.test/c/alice_cards', 'https://site.test/u/alice_cards');
        expect(html).not.toContain('<b>');
        expect(html).not.toContain('<Sol Ring>');
        expect(html).toContain('Tom &amp; Jerry&#39;s &quot;cards&quot; &lt;b&gt;here&lt;/b&gt; · 2 signed cards');
        expect(html).toContain('<meta property="og:image" content="https://cdn.test/collection-photos/a.jpg">');
        expect(html).toContain('<meta property="og:image:width" content="1400">');
        expect(html).toContain('<meta http-equiv="refresh" content="0; url=https://site.test/u/alice_cards">');
    });

    it('falls back to the logo with no photo', () => {
        const html = collectionSharePage({ ...collection, newestPhoto: null }, 's', 'f');
        expect(html).toContain('logo.png');
        expect(html).toContain('<meta name="twitter:card" content="summary">');
    });

    it('has a neutral page that says nothing about the collection', () => {
        const html = unavailableCollectionPage('https://site.test/c/x', 'https://site.test/u/x');
        expect(html).toContain("This collection isn&#39;t available.");
        expect(html).toContain('url=https://site.test/u/x');
    });
});
