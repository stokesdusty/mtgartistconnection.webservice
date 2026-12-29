import { cleanFolderName, sameFolderName } from './photoFolders';

describe('cleanFolderName', () => {
    it('trims and collapses spaces', () => {
        expect(cleanFolderName('  Rebecca   Guay \n alters ')).toBe('Rebecca Guay alters');
    });

    it('needs a name of up to 40 characters', () => {
        expect(() => cleanFolderName('   ')).toThrow('Give the folder a name.');
        expect(() => cleanFolderName(null)).toThrow('Give the folder a name.');
        expect(cleanFolderName('x'.repeat(40))).toHaveLength(40);
        expect(() => cleanFolderName('x'.repeat(41))).toThrow('Keep folder names to 40 characters.');
    });

    it('refuses contact details', () => {
        for (const name of ['me@example.com', 'www.example.com', 'call 916 555 0134']) {
            expect(() => cleanFolderName(name)).toThrow("Folder names can't include emails, phone numbers, addresses or links.");
        }
        expect(cleanFolderName('4th Edition proofs')).toBe('4th Edition proofs');
    });
});

it('compares names without case', () => {
    expect(sameFolderName('Alters', 'alters')).toBe(true);
    expect(sameFolderName('Alters', 'Proofs')).toBe(false);
});
