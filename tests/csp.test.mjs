// Content-Security-Policy of the app (TEL-123): the <meta> in web/index.html.
// It keeps the hashes of the inline scripts right and every outside address the app calls in connect-src.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

const web = (f) => readFileSync(new URL(`../web/${f}`, import.meta.url), 'utf8');
const html = web('index.html');
const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1] || '';
const dir = (name) => (csp.split(';').map((d) => d.trim().split(/\s+/)).find((d) => d[0] === name) || []).slice(1);

test('csp: one policy, before the first script', () => {
  assert.ok(csp, 'no CSP <meta> in index.html');
  assert.equal(html.match(/http-equiv="Content-Security-Policy"/g).length, 1);
  assert.ok(html.indexOf('Content-Security-Policy') < html.indexOf('<script'), 'the policy must come before any script');
});

test('csp: every inline script is allowed by its hash, and nothing else is', () => {
  // Raw file bytes: the browser hashes exactly what is between <script> and </script>.
  const raw = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
  const blocks = [...raw.matchAll(/<script(?:\s+id="[^"]*")?>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(blocks.length > 0);
  const want = blocks.map((b) => `'sha256-${createHash('sha256').update(b, 'utf8').digest('base64')}'`);
  const have = dir('script-src').filter((s) => s.startsWith("'sha256-"));
  for (const h of want) assert.ok(have.includes(h), `inline script changed: put ${h} in script-src of the CSP in index.html`);
  assert.equal(have.length, want.length, 'remove the hash of an inline script that is gone');
  assert.ok(!dir('script-src').includes("'unsafe-inline'") && !dir('script-src').includes("'unsafe-eval'"));
});

test('csp: no inline event handlers (onclick=… would be blocked)', () => {
  assert.doesNotMatch(html, /\son[a-z]+="/);
});

test('csp: every https origin the app code calls is in connect-src', () => {
  const allowed = dir('connect-src');
  // Addresses that are only links, credits or comments, never fetched by the page.
  const notFetched = new Set(['https://costgal.github.io', 'https://www.openstreetmap.org', 'https://openfreemap.org',
    'https://maplibre.org', 'https://overturemaps.org', 'https://rest.citybus.gr', 'https://patra.citybus.gr', 'https://corfu.citybus.gr', 'https://www.dpa.gr']);
  const files = readdirSync(new URL('../web/js/', import.meta.url)).filter((f) => f.endsWith('.js'));
  const origins = new Set();
  for (const f of files) for (const m of web(`js/${f}`).matchAll(/https:\/\/[a-z0-9.-]+\.[a-z]{2,}/g)) origins.add(m[0]);
  for (const o of origins) if (!notFetched.has(o)) assert.ok(allowed.includes(o), `${o} is called by web/js but not in connect-src`);
});
