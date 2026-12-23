// Health check (TEL-428). Run by .github/workflows/health-check.yml every 10 min.
// Checks the live app and worker from outside, like a user would, and posts to Slack (#alerts) only when a check
// changes: one message when it breaks (after 2 failed runs in a row, so a deploy in progress does not alert), one when
// it is fixed. What each check means and what to do: docs/CI-AND-DEPLOY.md, «Health check».
// Calls: the site, the worker at its custom domain (/health, also for the citybus token expiry per city, /version, one live stop through the worker, so citybus.gr
// is called at most once per run and only on a worker cache miss), the old workers.dev address (/health only, still
// used by older app versions), Google Safe Browsing (only with SAFE_BROWSING_KEY), TLS of all hosts.
// Env: SLACK_ALERTS_WEBHOOK (optional: without it, it only prints), SAFE_BROWSING_KEY (optional), STATE_FILE.
// Usage: node scripts/health-check.mjs [--dry | --test]   (--dry: print, never post; --test: one test message per webhook)
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { connect } from 'node:tls';
import { pathToFileURL } from 'node:url';

export const SITE = 'https://costgal.github.io/patra-bus/';
// TEL-435: the app calls the custom domain since v0.9.5; workers.dev stays on for older installed versions.
export const WORKER = 'https://api.projectcodehq.com';
export const OLD_WORKER = 'https://patra-bus.patra-bus.workers.dev';
const ORIGIN = 'https://costgal.github.io'; // the worker answers the app's own origin (ALLOWED_ORIGIN)
const TEST_STOP = '1011'; // the smoke-test stop (CLAUDE.md)
export const FAILS_TO_ALERT = 2;
export const CERT_MIN_DAYS = 14;

const get = (url, init = {}) => fetch(url, { ...init, signal: AbortSignal.timeout(15000), headers: { Origin: ORIGIN, ...init.headers } });

// Each check -> { ok: true } | { ok: false, why } | { skip: true, why }.
export async function checkSite() {
  const r = await get(SITE);
  return r.ok ? { ok: true } : { ok: false, why: `η σελίδα απαντά ${r.status}` };
}

async function workerHealth(base) {
  const host = new URL(base).host;
  const r = await get(`${base}/health`);
  if (!r.ok) return `${host}/health απαντά ${r.status}`;
  const b = await r.json().catch(() => null);
  return b?.ok === true ? null : `${host}/health δεν λέει ok`;
}

export async function checkWorker() {
  const errs = (await Promise.all([WORKER, OLD_WORKER].map(workerHealth))).filter(Boolean);
  return errs.length ? { ok: false, why: errs.join(', ') } : { ok: true };
}

// CLAUDE.md rule 4 (no beacons): Cloudflare's Network Error Logging, a zone setting, adds NEL / Report-To headers that
// make the browser send network-error reports to Cloudflare. Kostas turned it off for projectcodehq.com (2026-12-06);
// this check says so if it comes back. Pure on a Headers-like object, so the unit test covers it.
export const beaconHeaders = (headers) => ['nel', 'report-to'].filter((h) => headers.get(h) != null);

export async function checkNoBeacon() {
  const r = await get(`${WORKER}/health`);
  const found = beaconHeaders(r.headers);
  return found.length ? { ok: false, why: `το ${new URL(WORKER).host} στέλνει ${found.join(' + ')} (Cloudflare → Network → Network Error Logging: Off)` } : { ok: true };
}

// The deployed i18n.js is stamped at deploy (scripts/stamp-cache.mjs); the worker gets the same values as vars.
export const readStamp = (src) => ({
  version: /export const APP_VERSION = '([^']*)'/.exec(src)?.[1] ?? null,
  build: /export const APP_BUILD = '([^']*)'/.exec(src)?.[1] ?? null,
});

export function compareVersions(site, worker) {
  if (!site.version || !worker?.app) return { ok: false, why: 'δεν διαβάζεται η έκδοση' };
  if (site.version !== worker.app) return { ok: false, why: `site ${site.version}, worker ${worker.app}` };
  if (site.build && worker.build && site.build !== worker.build) return { ok: false, why: `ίδια έκδοση ${site.version} αλλά άλλο commit (site ${site.build}, worker ${worker.build})` };
  return { ok: true };
}

export async function checkVersions() {
  const [s, w] = await Promise.all([get(new URL('js/i18n.js', SITE)), get(`${WORKER}/version`)]);
  if (!s.ok || !w.ok) return { ok: false, why: `site ${s.status}, worker ${w.status}` };
  return compareVersions(readStamp(await s.text()), await w.json().catch(() => null));
}

export async function checkCitybus() {
  const r = await get(`${WORKER}/api/live/${TEST_STOP}`);
  if (!r.ok) return { ok: false, why: `ζωντανά της στάσης ${TEST_STOP}: ${r.status}` };
  return (await r.json().catch(() => null)) ? { ok: true } : { ok: false, why: 'άδεια ή χαλασμένη απάντηση' };
}

// TEL-149: the worker's timer renews each city's citybus token hours before it expires, and KV drops a token when it
// expires, so a city with no token (null) or one that expires within the hour means the renewal is broken. Pure on
// the /health body, so the unit test covers it. Only expiry dates are read; /health never carries the token itself.
export const TOKEN_MIN_LEFT_S = 60 * 60;
export function tokenProblems(health, nowS = Math.floor(Date.now() / 1000)) {
  const cities = health?.cities;
  if (!cities || !Object.keys(cities).length) return ['το /health δεν δείχνει πόλεις'];
  return Object.entries(cities)
    .filter(([, c]) => !(Number.isFinite(c?.tokenExp) && c.tokenExp - nowS >= TOKEN_MIN_LEFT_S))
    .map(([id, c]) => (Number.isFinite(c?.tokenExp) ? `${id}: το κλειδί λήγει σε ${Math.max(0, Math.round((c.tokenExp - nowS) / 60))} λεπτά` : `${id}: δεν υπάρχει κλειδί`));
}

export async function checkToken() {
  const r = await get(`${WORKER}/health`);
  if (!r.ok) return { ok: false, why: `/health απαντά ${r.status}` };
  const body = await r.json().catch(() => null);
  // A worker from before TEL-149 has no timer: Corfu may rightly have no token there, so say nothing yet.
  if (body?.ok === true && body.tokenTimer !== true) return { skip: true, why: 'ο worker δεν έχει ακόμα το χρονόμετρο' };
  const errs = tokenProblems(body);
  return errs.length ? { ok: false, why: errs.join(', ') } : { ok: true };
}

// Google Safe Browsing Lookup API v4 (what Chrome and Safari use for «Deceptive website»). Free, needs a key.
export async function checkSafeBrowsing(key = process.env.SAFE_BROWSING_KEY) {
  if (!key) return { skip: true, why: 'χωρίς SAFE_BROWSING_KEY' };
  const r = await fetch(`https://safebrowsing.googleapis.com/v4/threatMatches:find?key=${encodeURIComponent(key)}`, {
    method: 'POST',
    signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client: { clientId: 'patra-bus-health', clientVersion: '1' },
      threatInfo: {
        threatTypes: ['MALWARE', 'SOCIAL_ENGINEERING', 'UNWANTED_SOFTWARE', 'POTENTIALLY_HARMFUL_APPLICATION'],
        platformTypes: ['ANY_PLATFORM'],
        threatEntryTypes: ['URL'],
        threatEntries: [{ url: SITE }, { url: `${WORKER}/` }],
      },
    }),
  });
  if (!r.ok) return { skip: true, why: `Google απαντά ${r.status}` }; // our key or quota, not a flag on the site
  const b = await r.json();
  const hits = (b.matches || []).map((m) => `${m.threatType} στο ${m.threat?.url}`);
  return hits.length ? { ok: false, why: `η Google το σημαδεύει: ${hits.join(', ')}` } : { ok: true };
}

const certDays = (host) => new Promise((resolve, reject) => {
  const s = connect({ host, port: 443, servername: host, timeout: 15000 }, () => {
    const to = s.getPeerCertificate()?.valid_to;
    s.end();
    resolve(to ? (Date.parse(to) - Date.now()) / 86400000 : NaN);
  });
  s.on('timeout', () => s.destroy(new Error('timeout')));
  s.on('error', reject);
});

export async function checkCerts() {
  const out = [];
  for (const host of [new URL(SITE).host, new URL(WORKER).host, new URL(OLD_WORKER).host]) {
    const d = await certDays(host);
    if (!(d >= CERT_MIN_DAYS)) out.push(`${host}: λήγει σε ${Math.floor(d)} μέρες`);
  }
  return out.length ? { ok: false, why: out.join(', ') } : { ok: true };
}

export const CHECKS = {
  site: ['Το site', checkSite],
  worker: ['Ο worker', checkWorker],
  nobeacon: ['Χωρίς NEL / Report-To (κανόνας 4)', checkNoBeacon],
  versions: ['Ίδια έκδοση site και worker', checkVersions],
  citybus: ['Δεδομένα citybus μέσω worker', checkCitybus],
  token: ['Κλειδί citybus ανά πόλη', checkToken],
  google: ['Google Safe Browsing', checkSafeBrowsing],
  certs: ['Πιστοποιητικά HTTPS', checkCerts],
};

// prev state + this run's results -> { state, messages }. Pure, so the unit test covers the alert rules.
// state[id] = { fails, alerted, since } ; a skipped check keeps its state untouched.
export function decide(prev, results, now = Date.now()) {
  const state = structuredClone(prev || {});
  const messages = [];
  for (const [id, res] of Object.entries(results)) {
    const label = CHECKS[id]?.[0] ?? id;
    const s = state[id] || { fails: 0, alerted: false, since: null };
    if (res.skip) { state[id] = s; continue; }
    if (res.ok) {
      if (s.alerted) {
        const mins = s.since != null ? Math.round((now - s.since) / 60000) : null;
        messages.push(`🟢 Διορθώθηκε: ${label}${mins != null ? ` (κράτησε περίπου ${mins} λεπτά)` : ''}`);
      }
      state[id] = { fails: 0, alerted: false, since: null };
      continue;
    }
    s.fails += 1;
    s.since ??= now;
    if (!s.alerted && s.fails >= FAILS_TO_ALERT) {
      messages.push(`🔴 Πρόβλημα: ${label}: ${res.why}`);
      s.alerted = true;
    }
    state[id] = s;
  }
  return { state, messages };
}

async function runAll() {
  const results = {};
  for (const [id, [, fn]] of Object.entries(CHECKS)) {
    try {
      results[id] = await fn();
    } catch (err) {
      results[id] = { ok: false, why: `σφάλμα: ${err?.name === 'TimeoutError' ? 'δεν απάντησε σε 15 δευτερόλεπτα' : err?.message || err}` };
    }
  }
  return results;
}

async function postSlack(text, name = 'SLACK_ALERTS_WEBHOOK') {
  const hook = process.env[name];
  if (!hook) return console.log(`(no ${name}: not posted)`);
  const r = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(15000) }).catch(() => null);
  if (!r?.ok) console.log(`::warning::Slack did not accept the message (${r?.status ?? 'no answer'})`); // never print the hook
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--test')) {
    // One test message to each Slack webhook we have, to see that they work. Runs no checks.
    for (const name of ['SLACK_ALERTS_WEBHOOK', 'SLACK_DEPLOY_WEBHOOK']) await postSlack(`🧪 Δοκιμή: το ${name} δουλεύει.`, name);
    process.exit(0);
  }
  const dry = process.argv.includes('--dry');
  const file = process.env.STATE_FILE || '.health/state.json';
  const prev = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'));
  const results = await runAll();
  for (const [id, r] of Object.entries(results)) console.log(`${r.skip ? 'SKIP' : r.ok ? 'OK  ' : 'FAIL'} ${id}${r.why ? `: ${r.why}` : ''}`);
  const { state, messages } = decide(prev, results);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(state));
  if (messages.length) {
    const run = process.env.GITHUB_RUN_ID ? `\n<https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}|Λεπτομέρειες>` : '';
    const text = `${messages.join('\n')}${run}`;
    console.log(text);
    if (!dry) await postSlack(text);
  }
}
