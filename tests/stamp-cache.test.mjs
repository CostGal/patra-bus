import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stamp } from '../scripts/stamp-cache.mjs';

test('stamp: replaces the CACHE line only, idempotent across shas', () => {
  const sw = readFileSync(new URL('../web/sw.js', import.meta.url), 'utf8');
  const a = stamp(sw, 'f596769b671e8f9674ae83f2bf1ef5c8d1096566');
  assert.ok(a.includes("const CACHE = 'patra-bus-f596769b';"));
  assert.equal(a.length - sw.length, "patra-bus-f596769b".length - "patra-bus-v18".length);
  const b = stamp(a, '0123456789abcdef');
  assert.ok(b.includes("const CACHE = 'patra-bus-01234567';") && !b.includes('f596769b'));
});

test('stamp: refuses a file without a CACHE line', () => {
  assert.throws(() => stamp('const X = 1;', 'abcdef12'), /CACHE line not found/);
});

// TEL-406: the live app shows the release it was deployed from, never a hand-typed number.
test('stampVersion: a release tag sets APP_VERSION and the commit sets APP_BUILD', async () => {
  const { stampVersion, versionFromTag } = await import('../scripts/stamp-cache.mjs');
  const src = readFileSync(new URL('../web/js/i18n.js', import.meta.url), 'utf8');
  const out = stampVersion(src, 'f596769b671e8f96', 'v1.2.3');
  assert.match(out, /^export const APP_VERSION = '1\.2\.3';$/m);
  assert.match(out, /^export const APP_BUILD = 'f596769b';$/m);
  assert.equal(versionFromTag('v0.9.1'), '0.9.1');
  for (const notTag of ['main', 'claude/TEL-406-x', 'v0.9', '0.9.1', '', undefined]) assert.equal(versionFromTag(notTag), null);
});

test('stampVersion: a branch or preview keeps the committed APP_VERSION, still stamps the commit', async () => {
  const { stampVersion } = await import('../scripts/stamp-cache.mjs');
  const src = readFileSync(new URL('../web/js/i18n.js', import.meta.url), 'utf8');
  const committed = src.match(/APP_VERSION = '([^']+)'/)[1];
  const out = stampVersion(src, '0123456789abcdef', 'main');
  assert.ok(out.includes(`export const APP_VERSION = '${committed}';`));
  assert.match(out, /^export const APP_BUILD = '01234567';$/m);
  assert.throws(() => stampVersion('const X = 1;', 'abcdef12', 'v1.0.0'), /not found/);
});
