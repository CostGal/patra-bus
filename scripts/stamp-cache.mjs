// Deploy-time only: stamps CACHE in web/sw.js with the commit, so nobody bumps it by hand (and PRs don't conflict on it).
// TEL-406: also stamps web/js/i18n.js: APP_BUILD = the commit, and APP_VERSION = the release tag (v0.9.2 -> 0.9.2) when
// the run is on one. So the version the app shows is always the release it was deployed from; nobody types it.
// Usage: node scripts/stamp-cache.mjs [sha] [tag]
//   sha defaults to GITHUB_SHA, CF_PAGES_COMMIT_SHA, then `git rev-parse HEAD`
//   tag defaults to GITHUB_REF_NAME; anything that is not vX.Y.Z (a branch, a preview) leaves APP_VERSION as committed.
// The committed files keep their values; run this on the deploy checkout only.
import { readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';

const SW = new URL('../web/sw.js', import.meta.url);
const I18N = new URL('../web/js/i18n.js', import.meta.url);
const RE = /^const CACHE = '[^']*';/m;
const VERSION_LINE = /^export const APP_VERSION = '[^']*';/m;
const BUILD_LINE = /^export const APP_BUILD = '[^']*';/m;
const TAG_RE = /^v(\d+\.\d+\.\d+)$/;

export function stamp(source, sha) {
  if (!RE.test(source)) throw new Error('stamp-cache: CACHE line not found in sw.js');
  return source.replace(RE, `const CACHE = 'patra-bus-${sha.slice(0, 8)}';`);
}

// 'v0.9.2' -> '0.9.2'; anything else -> null (not a release tag).
export const versionFromTag = (tag) => TAG_RE.exec(String(tag ?? ''))?.[1] ?? null;

export function stampVersion(source, sha, tag) {
  if (!VERSION_LINE.test(source) || !BUILD_LINE.test(source)) throw new Error('stamp-cache: APP_VERSION/APP_BUILD line not found in i18n.js');
  let out = source.replace(BUILD_LINE, `export const APP_BUILD = '${sha.slice(0, 8)}';`);
  const v = versionFromTag(tag);
  if (v) out = out.replace(VERSION_LINE, `export const APP_VERSION = '${v}';`);
  return out;
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  const sha = process.argv[2] || process.env.GITHUB_SHA || process.env.CF_PAGES_COMMIT_SHA || execSync('git rev-parse HEAD').toString().trim();
  if (!/^[0-9a-f]{7,40}$/i.test(sha)) throw new Error('stamp-cache: bad sha');
  const tag = process.argv[3] || process.env.GITHUB_REF_NAME || '';
  writeFileSync(SW, stamp(readFileSync(SW, 'utf8'), sha));
  writeFileSync(I18N, stampVersion(readFileSync(I18N, 'utf8'), sha, tag));
  console.log(`CACHE -> patra-bus-${sha.slice(0, 8)}; APP_BUILD -> ${sha.slice(0, 8)}; APP_VERSION -> ${versionFromTag(tag) ?? '(as committed)'}`);
}
