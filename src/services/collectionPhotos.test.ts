import {
    cleanPhotoInput,
    cleanRejectionReason,
    MAX_REJECTION_REASON_LENGTH,
    detailsChanged,
    MAX_CREDIT_NAME_LENGTH,
    MAX_NOTE_LENGTH,
    MAX_SIGNED_AT_LENGTH,
    nextPhotoStatus,
    PhotoInput,
} from './collectionPhotos';

const input = (overrides: Partial<PhotoInput> = {}): PhotoInput => ({
    kind: 'signed',
    scryfallId: '0000579F-7B35-4ED3-B44C-DB2A538066FE',
    cardName: "  Gaea's   Liege ",
    artistName: 'Rebecca Guay',
    artistIds: ['64b000000000000000000001'],
    set: 'LEA',
    collectorNumber: '1',
    creditName: ' Rebecca Guay ',
    signedAt: 'MagicCon Las Vegas',
    note: 'Signed in silver',
    isPublic: false,
    ...overrides,
});

describe('cleanPhotoInput', () => {
    it('takes a typed-in name and artist without a Scryfall card, with no contact details', () => {
        const typed = cleanPhotoInput(input({ scryfallId: null, set: null, collectorNumber: null, cardName: ' Goblin  token playmat ', artistName: ' Kaja Foglio ' }));
        expect(typed).toMatchObject({ scryfallId: '', cardName: 'Goblin token playmat', artistName: 'Kaja Foglio', set: '', collectorNumber: '' });
        expect(cleanPhotoInput(input({ scryfallId: null, artistName: null })).artistName).toBe('');
        expect(() => cleanPhotoInput(input({ scryfallId: null, cardName: 'Buy at www.shop.test' })))
            .toThrow("The name can't include emails, phone numbers, addresses or links.");
        expect(() => cleanPhotoInput(input({ scryfallId: null, artistName: 'me@example.com' })))
            .toThrow("Artist name can't include emails, phone numbers, addresses or links.");
    });

    it('trims and normalizes every field', () => {
        expect(cleanPhotoInput(input())).toEqual({
            kind: 'signed',
            scryfallId: '0000579f-7b35-4ed3-b44c-db2a538066fe',
            cardName: "Gaea's Liege",
            artistName: 'Rebecca Guay',
            artistIds: ['64b000000000000000000001'],
            set: 'lea',
            collectorNumber: '1',
            creditName: 'Rebecca Guay',
            signedAt: 'MagicCon Las Vegas',
            note: 'Signed in silver',
        });
    });

    it('stores missing optional text as empty strings', () => {
        expect(cleanPhotoInput({ kind: 'altered', cardName: 'Sol Ring', isPublic: true })).toMatchObject({
            scryfallId: '', artistName: '', artistIds: [], set: '', collectorNumber: '', creditName: '', signedAt: '', note: '',
        });
    });

    it.each([
        ['note', MAX_NOTE_LENGTH, 'Notes'],
        ['creditName', MAX_CREDIT_NAME_LENGTH, 'Credit'],
        ['signedAt', MAX_SIGNED_AT_LENGTH, 'Where it was signed'],
    ] as const)('limits %s to %i characters', (field, max, label) => {
        expect(cleanPhotoInput(input({ [field]: 'x'.repeat(max) }))[field]).toHaveLength(max);
        expect(() => cleanPhotoInput(input({ [field]: 'x'.repeat(max + 1) }))).toThrow(`${label} must be ${max} characters or fewer.`);
    });

    it.each([
        ['note', 'DM me at seller@example.com'],
        ['note', 'call 555-123-4567'],
        ['creditName', 'https://my-shop.example'],
        ['signedAt', '123 Main Street'],
    ] as const)('rejects contact details in %s (%p)', (field, text) => {
        expect(() => cleanPhotoInput(input({ [field]: text }))).toThrow("can't include emails, phone numbers, addresses or links");
    });

    it('requires a known kind and a card name', () => {
        expect(() => cleanPhotoInput(input({ kind: 'forged' }))).toThrow('Choose signed, altered or painted artist proof.');
        expect(() => cleanPhotoInput(input({ cardName: '   ' }))).toThrow('Choose the card in the photo.');
    });

    it('checks the Scryfall id and artist ids', () => {
        expect(() => cleanPhotoInput(input({ scryfallId: 'not-an-id' }))).toThrow("couldn't be found");
        expect(() => cleanPhotoInput(input({ artistIds: ['nope'] }))).toThrow("artists couldn't be found");
        const five = Array.from({ length: 5 }, (_, i) => `64b00000000000000000000${i}`);
        expect(() => cleanPhotoInput(input({ artistIds: five }))).toThrow('Choose up to 4 artists.');
        expect(cleanPhotoInput(input({ artistIds: [five[0], five[0]] })).artistIds).toEqual([five[0]]);
    });
});

describe('detailsChanged', () => {
    const stored = cleanPhotoInput(input());

    it('is false for the same details, however they were typed', () => {
        expect(detailsChanged(stored, cleanPhotoInput(input({ note: '  Signed   in silver ' })))).toBe(false);
    });

    it('is true when any detail changes, including the artists', () => {
        expect(detailsChanged(stored, cleanPhotoInput(input({ note: 'Signed in gold' })))).toBe(true);
        expect(detailsChanged(stored, cleanPhotoInput(input({ kind: 'altered' })))).toBe(true);
        expect(detailsChanged(stored, cleanPhotoInput(input({ artistIds: [] })))).toBe(true);
    });

    it('treats a missing stored field as blank', () => {
        const { note, ...withoutNote } = stored;
        expect(detailsChanged(withoutNote, cleanPhotoInput(input({ note: '' })))).toBe(false);
    });
});

describe('nextPhotoStatus', () => {
    it('keeps private photos private', () => {
        for (const current of [null, 'private', 'pending', 'approved', 'rejected'] as const) {
            expect(nextPhotoStatus(current, { isPublic: false, changed: true })).toBe('private');
        }
    });

    it('sends new and newly public photos to review', () => {
        expect(nextPhotoStatus(null, { isPublic: true, changed: true })).toBe('pending');
        expect(nextPhotoStatus('private', { isPublic: true, changed: false })).toBe('pending');
    });

    it('sends any change to a public photo back to review', () => {
        expect(nextPhotoStatus('approved', { isPublic: true, changed: true })).toBe('pending');
        expect(nextPhotoStatus('rejected', { isPublic: true, changed: true })).toBe('pending');
    });

    it('leaves an unchanged public photo as it was', () => {
        expect(nextPhotoStatus('approved', { isPublic: true, changed: false })).toBe('approved');
        expect(nextPhotoStatus('rejected', { isPublic: true, changed: false })).toBe('rejected');
        expect(nextPhotoStatus('pending', { isPublic: true, changed: false })).toBe('pending');
    });
});

describe('cleanRejectionReason', () => {
    it('trims the reason the owner will see', () => {
        expect(cleanRejectionReason('  Too   blurry to see the signature. ')).toBe('Too blurry to see the signature.');
    });

    it.each([undefined, null, '', '   '])('requires a reason (%p)', (raw) => {
        expect(() => cleanRejectionReason(raw)).toThrow('Give a reason for the rejection.');
    });

    it('limits its length', () => {
        expect(cleanRejectionReason('x'.repeat(MAX_REJECTION_REASON_LENGTH))).toHaveLength(MAX_REJECTION_REASON_LENGTH);
        expect(() => cleanRejectionReason('x'.repeat(MAX_REJECTION_REASON_LENGTH + 1))).toThrow('280 characters or fewer');
    });
});
