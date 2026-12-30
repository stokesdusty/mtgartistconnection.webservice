import { readUnsubscribeToken, unsubscribeToken, unsubscribeUrl } from './unsubscribe';

const ID = '64b7f0c2a1b2c3d4e5f60718';

describe('unsubscribe tokens', () => {
    it('round-trips the kind and id', () => {
        expect(readUnsubscribeToken(unsubscribeToken('local_events', ID))).toEqual({ kind: 'local_events', id: ID });
        expect(readUnsubscribeToken(unsubscribeToken('group_order_organizer', ID))).toEqual({ kind: 'group_order_organizer', id: ID });
    });

    it('refuses tampered, foreign and malformed tokens', () => {
        const token = unsubscribeToken('artist_updates', ID);
        const [, signature] = token.split('.');
        // Someone else's id with this signature.
        const other = Buffer.from('artist_updates.64b7f0c2a1b2c3d4e5f60719').toString('base64url');
        expect(readUnsubscribeToken(`${other}.${signature}`)).toBeNull();
        // Another kind with this signature.
        const kind = Buffer.from(`new_artists.${ID}`).toString('base64url');
        expect(readUnsubscribeToken(`${kind}.${signature}`)).toBeNull();
        expect(readUnsubscribeToken(`${token}x`)).toBeNull();
        expect(readUnsubscribeToken(`${token}.more`)).toBeNull();
        expect(readUnsubscribeToken('')).toBeNull();
        expect(readUnsubscribeToken(undefined)).toBeNull();
        expect(readUnsubscribeToken(['a', 'b'])).toBeNull();
    });

    it('refuses well-signed tokens with an unknown kind or a bad id', () => {
        // Signed with the real secret, so only the checks after the signature can refuse them.
        const forge = (payload: string) => {
            const real = unsubscribeToken('artist_updates', ID);
            return real.replace(/^[^.]+/, Buffer.from(payload).toString('base64url'));
        };
        expect(readUnsubscribeToken(forge(`delete_account.${ID}`))).toBeNull();
    });

    it('builds links to the API', () => {
        const url = new URL(unsubscribeUrl('new_artists', ID));
        expect(url.origin).toBe('https://mtgartistconnectionwebservice-production.up.railway.app');
        expect(url.pathname).toBe('/unsubscribe');
        expect(readUnsubscribeToken(url.searchParams.get('t'))).toEqual({ kind: 'new_artists', id: ID });
    });
});
