import {
    cleanUsername,
    isReservedUsername,
    USERNAME_MAX_LENGTH,
    USERNAME_MIN_LENGTH,
    usernameChangeableAt,
    usernameChangeCutoff,
    usernameCooldownMessage,
} from './usernames';

describe('usernameChangeableAt', () => {
    const now = new Date('2027-03-01T12:00:00Z');

    it('allows a change when there has never been one', () => {
        expect(usernameChangeableAt(undefined, now)).toBeNull();
        expect(usernameChangeableAt(null, now)).toBeNull();
    });

    it('blocks changes for 30 days after the last one', () => {
        expect(usernameChangeableAt(new Date('2027-02-20T12:00:00Z'), now)?.toISOString()).toBe('2027-03-22T12:00:00.000Z');
        expect(usernameChangeableAt(new Date('2027-01-30T12:00:01Z'), now)?.toISOString()).toBe('2027-03-01T12:00:01.000Z');
    });

    it('allows a change from exactly 30 days on', () => {
        expect(usernameChangeableAt(new Date('2027-01-30T12:00:00Z'), now)).toBeNull();
        expect(usernameChangeableAt(new Date('2026-12-01T00:00:00Z'), now)).toBeNull();
    });

    it('agrees with the cutoff used in the database filter', () => {
        const cutoff = usernameChangeCutoff(now);
        expect(cutoff.toISOString()).toBe('2027-01-30T12:00:00.000Z');
        expect(usernameChangeableAt(cutoff, now)).toBeNull();
        expect(usernameChangeableAt(new Date(cutoff.getTime() + 1), now)).not.toBeNull();
    });
});

describe('usernameCooldownMessage', () => {
    it('names the first whole day the user can change it again', () => {
        expect(usernameCooldownMessage(new Date('2027-03-22T12:00:00Z')))
            .toBe('You can change your username once every 30 days. You can change it again on March 23, 2027.');
        expect(usernameCooldownMessage(new Date('2027-03-22T00:00:00Z'))).toMatch(/again on March 22, 2027\.$/);
    });
});

describe('cleanUsername', () => {
    it('trims and lowercases', () => {
        expect(cleanUsername('  Card_Runner42 ')).toBe('card_runner42');
    });

    it('enforces the length limits', () => {
        expect(() => cleanUsername('ab')).toThrow(/3-24 characters/);
        expect(() => cleanUsername('x'.repeat(USERNAME_MAX_LENGTH + 1))).toThrow(/3-24 characters/);
        expect(cleanUsername('x'.repeat(USERNAME_MIN_LENGTH))).toBe('xxx');
        expect(cleanUsername('x'.repeat(USERNAME_MAX_LENGTH))).toHaveLength(USERNAME_MAX_LENGTH);
    });

    it('measures length after trimming', () => {
        expect(() => cleanUsername('  ab  ')).toThrow(/3-24 characters/);
    });

    it.each([undefined, null, '', '   '])('rejects a blank username (%p)', (raw) => {
        expect(() => cleanUsername(raw)).toThrow(/3-24 characters/);
    });

    it.each(['card runner', 'card.runner', 'card-runner', 'bob@mail', 'zoë_cards', 'ｃａｒｄｓ'])(
        'rejects characters other than letters, digits and underscores (%p)',
        (raw) => {
            expect(() => cleanUsername(raw)).toThrow(/letters, numbers and underscores/);
        },
    );

    it('refuses reserved names in any capitals', () => {
        expect(() => cleanUsername('Admin')).toThrow("That username isn't available.");
        expect(() => cleanUsername('MTGArtistConnection')).toThrow("That username isn't available.");
    });
});

describe('isReservedUsername', () => {
    it.each(['admin', 'support', 'moderator', 'staff', 'wizards', 'mtgartistconnection'])('reserves %p', (name) => {
        expect(isReservedUsername(name)).toBe(true);
    });

    it.each(['admin_', '_admin', 'ad_min', 'admin2', 'support_', 'staff99', 'wizards_1'])('catches the variant %p', (name) => {
        expect(isReservedUsername(name)).toBe(true);
    });

    it.each(['site_admin', 'the_moderator', 'mtgartistconnection_help', 'wizardsofthecoast_fan'])(
        'catches %p, which contains a staff word',
        (name) => {
            expect(isReservedUsername(name)).toBe(true);
        },
    );

    it.each(['card_runner', 'alice', 'staffordshire', 'supporter', 'moderna', 'wizard_bob', 'magic_mike'])(
        'allows the ordinary name %p',
        (name) => {
            expect(isReservedUsername(name)).toBe(false);
        },
    );
});
