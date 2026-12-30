import { canDeleteComment, cleanComment, MAX_COMMENT_LENGTH, targetKey } from './collectionSocial';

describe('cleanComment', () => {
    it('trims, squeezes spaces and keeps at most one blank line', () => {
        expect(cleanComment('  Nice\t  binder \n\n\n\n see you at  MagicCon ')).toBe('Nice binder\n\nsee you at MagicCon');
        expect(cleanComment('line one\nline two')).toBe('line one\nline two');
    });

    it('refuses empty, long and contact-detail comments', () => {
        expect(() => cleanComment('   ')).toThrow('Write a comment first.');
        expect(() => cleanComment(null)).toThrow('Write a comment first.');
        expect(cleanComment('x'.repeat(MAX_COMMENT_LENGTH))).toHaveLength(MAX_COMMENT_LENGTH);
        expect(() => cleanComment('x'.repeat(MAX_COMMENT_LENGTH + 1))).toThrow(`${MAX_COMMENT_LENGTH} characters`);
        expect(() => cleanComment('mail me: me@example.com')).toThrow("can't include");
    });
});

describe('canDeleteComment', () => {
    const c = { authorId: 'author', ownerId: 'owner' };
    it('allows the author, the owner and admins', () => {
        expect(canDeleteComment(c, { userId: 'author' })).toBe(true);
        expect(canDeleteComment(c, { userId: 'owner' })).toBe(true);
        expect(canDeleteComment(c, { userId: 'someone', isAdmin: true })).toBe(true);
        expect(canDeleteComment(c, { userId: 'someone' })).toBe(false);
        expect(canDeleteComment(c, { userId: null, isAdmin: true })).toBe(false);
    });
});

it('keys the collection and photos apart', () => {
    expect(targetKey(null)).toBe('collection');
    expect(targetKey('abc')).toBe('abc');
});
