import { cleanBio, cleanReportReason, lookupUsername } from './publicCollections';

describe('cleanBio', () => {
    it('trims and collapses spaces, keeping single line breaks', () => {
        expect(cleanBio('  Signed   cards \n\n  mostly Guay  ')).toBe('Signed cards\nmostly Guay');
        expect(cleanBio(null)).toBe('');
    });

    it('allows 160 characters', () => {
        expect(cleanBio('a'.repeat(160))).toHaveLength(160);
        expect(() => cleanBio('a'.repeat(161))).toThrow('Keep your bio to 160 characters.');
    });

    it('refuses contact details', () => {
        for (const bio of ['me@example.com', 'text 916 555 0134', 'www.example.com', 'https://x.test']) {
            expect(() => cleanBio(bio)).toThrow("Your bio can't include emails, phone numbers, addresses or links.");
        }
        expect(cleanBio('Looking for 4th Edition artist proofs')).toBe('Looking for 4th Edition artist proofs');
    });

    it('keeps HTML as text, to be escaped where it is shown', () => {
        expect(cleanBio('<b>bold</b>')).toBe('<b>bold</b>');
    });
});

describe('cleanReportReason', () => {
    it('needs 10 to 1000 characters', () => {
        expect(() => cleanReportReason(' short ')).toThrow("Tell us what's wrong in a sentence or two.");
        expect(cleanReportReason('  Not their photo.  ')).toBe('Not their photo.');
        expect(() => cleanReportReason('x'.repeat(1001))).toThrow('Reports are limited to 1000 characters.');
    });
});

describe('lookupUsername', () => {
    it('lowercases and trims names that could be usernames, and rejects the rest', () => {
        expect(lookupUsername(' Alice_Cards ')).toBe('alice_cards');
        for (const junk of ['ab', 'a'.repeat(25), 'has space', '<script>', '', null, undefined]) expect(lookupUsername(junk)).toBeNull();
    });
});
