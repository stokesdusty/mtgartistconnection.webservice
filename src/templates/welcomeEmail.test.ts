import { generateWelcomeEmail } from './welcomeEmail';

describe('generateWelcomeEmail', () => {
  it('returns a string', () => {
    expect(typeof generateWelcomeEmail()).toBe('string');
  });

  it('produces a valid HTML document', () => {
    const html = generateWelcomeEmail();
    expect(html).toContain('<!DOCTYPE html>');
    expect(html).toContain('<html>');
    expect(html).toContain('</html>');
  });

  it('contains the welcome heading', () => {
    expect(generateWelcomeEmail()).toContain('Welcome to MTG Artist Connection');
  });

  it('contains a Browse Artists call-to-action link', () => {
    expect(generateWelcomeEmail()).toContain('Browse Artists');
  });

  it('links to the www production site', () => {
    expect(generateWelcomeEmail()).toContain('https://www.mtgartistconnection.com');
  });

  it('mentions following artists', () => {
    expect(generateWelcomeEmail()).toContain('Follow artists');
  });

  it('mentions monitoring states', () => {
    expect(generateWelcomeEmail()).toContain('Monitor states');
  });
});

it('describes every kind of email we send', () => {
    const html = generateWelcomeEmail();
    expect(html).toContain('Turn off any of them in Settings, or with the unsubscribe link in each email.');
    expect(html).toContain("You'll get one daily email, only on days with something new");
    expect(html).toContain('If you join or run a group order, we also email you about it');
    expect(html).not.toContain('site updates');
});
