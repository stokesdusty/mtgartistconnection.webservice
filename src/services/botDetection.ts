// Signatures of automated clients that run JavaScript (and so trigger the page-view counter):
// search engines, SEO/audit tools, AI crawlers, uptime monitors and headless browsers.
// This only catches clients that identify themselves; a bot spoofing a normal browser passes.
const BOT_PATTERN = new RegExp([
    // generic
    'bot\\b', 'bot/', 'crawl', 'spider', 'slurp', 'scrap',
    // headless / automation
    'headless', 'phantomjs', 'puppeteer', 'playwright', 'selenium', 'webdriver',
    // audit and uptime tools
    'lighthouse', 'pagespeed', 'gtmetrix', 'pingdom', 'uptime',
    // search engines (names that don't already contain "bot")
    'mediapartners', 'google-inspectiontool', 'googleother', 'google-extended',
    'bingpreview', 'yandex', 'baiduspider',
    // SEO tools
    'ahrefs', 'semrush', 'mj12', 'dataforseo', 'screaming frog',
    // AI crawlers
    'chatgpt', 'claude-web', 'anthropic', 'perplexity', 'bytespider', 'ccbot', 'meta-externalagent',
    // link fetchers and HTTP libraries
    'facebookexternalhit', 'python-requests', 'python-urllib', 'curl/', 'wget',
    'go-http-client', 'axios/', 'node-fetch', 'okhttp', 'httpclient', 'java/',
].join('|'), 'i');

/** True when the user agent is missing or matches a known automated client. */
export function isBotUserAgent(userAgent: string | null | undefined): boolean {
    const ua = (userAgent ?? '').trim();
    if (!ua) return true;
    return BOT_PATTERN.test(ua);
}
