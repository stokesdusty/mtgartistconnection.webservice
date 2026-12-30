import { fonts, palette } from './emailLayout';
import { escapeHtml } from './groupOrderEmails';

// The small page behind an email's unsubscribe link: a confirm button, or the outcome.

export function unsubscribePage({ heading, text, token, settingsUrl }: { heading: string; text: string; token?: string; settingsUrl: string }): string {
    const form = token
        ? `<form method="post" action="?t=${encodeURIComponent(token)}">
            <button type="submit" style="margin-top: 24px; min-height: 44px; padding: 0 22px; border: 0; border-radius: 9px; background: ${palette.fg}; color: ${palette.surface}; font: 600 15px ${fonts.sans}; cursor: pointer;">Unsubscribe</button>
          </form>`
        : '';
    return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="robots" content="noindex">
  <title>${escapeHtml(heading)} · MTG Artist Connection</title>
</head>
<body style="margin: 0; background: ${palette.bg}; color: ${palette.fg}; font-family: ${fonts.sans};">
  <main style="max-width: 480px; margin: 64px auto; padding: 32px 28px; background: ${palette.surface}; border: 1px solid ${palette.line}; border-radius: 14px;">
    <p style="margin: 0 0 12px; font: 600 12px ${fonts.mono}; letter-spacing: 0.14em; text-transform: uppercase; color: ${palette.accentText};">MTG Artist Connection</p>
    <h1 style="margin: 0; font-size: 28px; line-height: 1.15; letter-spacing: -0.02em;">${escapeHtml(heading)}</h1>
    <p style="margin: 14px 0 0; font-size: 15px; line-height: 1.6; color: ${palette.muted};">${escapeHtml(text)}</p>
    ${form}
    <p style="margin: 28px 0 0; font-size: 13px; color: ${palette.faint};"><a href="${escapeHtml(settingsUrl)}" style="color: ${palette.muted};">Manage all your email settings</a></p>
  </main>
</body>
</html>`;
}
