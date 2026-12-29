/** Shared by the browser checks of figures: a server with a strict policy, and Chromium. */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
};

/** The policy that the runtime promises to work under: no inline script, style, or request. */
export const STRICT =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'none'; base-uri 'none'; form-action 'none'";

/** Serves folders by URL prefix, and pages given as text. */
export async function serve(folders, pages = {}, policy = STRICT) {
  const server = createServer(async (request, response) => {
    const url = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    const send = (status, type, body) =>
      response
        .writeHead(status, { 'content-type': type, 'content-security-policy': policy })
        .end(body);
    if (url === '/favicon.ico') return send(204, 'image/x-icon', '');
    if (pages[url] !== undefined) return send(200, TYPES[path.extname(url)], pages[url]);
    for (const [prefix, folder] of Object.entries(folders)) {
      if (!url.startsWith(prefix)) continue;
      const file = path.join(folder, url.slice(prefix.length));
      if (!file.startsWith(folder)) break;
      try {
        return send(200, TYPES[path.extname(file)] ?? 'text/plain', await readFile(file));
      } catch {
        break;
      }
    }
    send(404, 'text/plain', 'Not found');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { origin: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}

/** Chromium from MCF_CHROMIUM, /tmp/chromium, or Playwright's own download. */
export function launch() {
  const executablePath =
    process.env.MCF_CHROMIUM ?? (existsSync('/tmp/chromium') ? '/tmp/chromium' : undefined);
  return chromium.launch({
    ...(executablePath && { executablePath }),
    args: ['--no-sandbox', '--force-color-profile=srgb'],
  });
}

/**
 * Collects what must not happen on a page. KaTeX positions its parts with `style` attributes,
 * which a strict policy refuses; those reports are not about the runtime and are counted apart.
 */
export async function watch(page) {
  const problems = [];
  page.on('pageerror', (error) => problems.push(`error: ${error.message}`));
  page.on('console', (message) => {
    if (!['error', 'warning'].includes(message.type())) return;
    if (/Content Security Policy/.test(message.text())) return;
    problems.push(`console: ${message.text()}`);
  });
  page.on('requestfailed', (request) => problems.push(`request: ${request.url()}`));
  await page.addInitScript(() => {
    window.__policy = { katex: 0, other: [] };
    document.addEventListener('securitypolicyviolation', (event) => {
      const node = event.target;
      if (
        event.effectiveDirective === 'style-src-attr' &&
        (!(node instanceof Element) || node.closest('.katex'))
      )
        window.__policy.katex++;
      else
        window.__policy.other.push(
          `${event.effectiveDirective} ${event.blockedURI} ${node?.outerHTML?.slice(0, 120) ?? ''}`,
        );
    });
  });
  return {
    problems,
    async all() {
      const { other } = await page.evaluate(() => window.__policy);
      return [...problems, ...other.map((text) => `policy: ${text}`)];
    },
  };
}
