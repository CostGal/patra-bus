// Private stats page for the anonymous counters (counters.js). Two routes:
//   GET /stats              -> a static HTML page with a password field; holds no data and no secret.
//   GET /api/admin/counts   -> the counters, only with `Authorization: Bearer <STATS_TOKEN>`.
// STATS_TOKEN is a Cloudflare secret (worker/.dev.vars locally), never in the repo. The token never goes in a URL, and
// neither response is cacheable or readable by another site (no Access-Control-Allow-Origin).
import { readCounts, athensDay, METRICS } from './counters.js';
import { STATS_HTML } from './stats-page.js';

// SHA-256 both sides, then compare every byte: the time taken does not depend on how much of the token was right.
export async function tokenMatches(given, expected) {
  if (typeof given !== 'string' || typeof expected !== 'string' || !expected) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([given, expected].map((s) => crypto.subtle.digest('SHA-256', enc.encode(s))));
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const bearer = (request) => (request.headers.get('Authorization') || '').match(/^Bearer (.+)$/)?.[1] ?? '';

// 'YYYY-MM-DD' moved by k calendar days. Counting on the date itself, not in milliseconds, keeps a 23- or 25-hour day
// (the clock change in Athens) from skipping or repeating a day.
const shiftDay = (day, k) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + k);
  return d.toISOString().slice(0, 10);
};

// rows [{ day, metric, city, n }] -> {
//   today,
//   days60: the last 60 days, oldest first (today is the last one),
//   totals: [{ metric, city, today, d7, prev7, d30, prev30, all, series }]: d7 / d30 = the last 7 / 30 days with today,
//     prev7 / prev30 = the 7 / 30 days before those, series = one number per day of days60 (0 for a day with no row),
//   days: [{ day, metric, city, n }] (rows of the last 30 days, newest first) }.
// Everything is worked out from the same rows; nothing new is counted.
export function summarizeCounts(rows, now) {
  const today = athensDay(now);
  const days60 = Array.from({ length: 60 }, (_, i) => shiftDay(today, i - 59));
  const from7 = days60[53];
  const from14 = days60[46];
  const from30 = days60[30];
  const from60 = days60[0];
  const totals = new Map();
  for (const r of rows) {
    const key = `${r.metric}|${r.city}`;
    const t = totals.get(key) || { metric: r.metric, city: r.city, today: 0, d7: 0, prev7: 0, d30: 0, prev30: 0, all: 0, series: days60.map(() => 0) };
    t.all += r.n;
    if (r.day >= from30) t.d30 += r.n;
    else if (r.day >= from60) t.prev30 += r.n;
    if (r.day >= from7) t.d7 += r.n;
    else if (r.day >= from14) t.prev7 += r.n;
    const i = days60.indexOf(r.day);
    if (i >= 0) t.series[i] += r.n;
    if (r.day === today) t.today += r.n;
    totals.set(key, t);
  }
  const order = (a, b) => METRICS.indexOf(a.metric) - METRICS.indexOf(b.metric) || a.city.localeCompare(b.city);
  const days = rows.filter((r) => r.day >= from30).sort((a, b) => b.day.localeCompare(a.day) || order(a, b));
  return { today, days60, totals: [...totals.values()].sort(order), days };
}

// The page itself is in stats-page.js (TEL-392); it holds no data and no secret.
export { STATS_HTML };

const PRIVATE_HEADERS = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex',
  'X-Content-Type-Options': 'nosniff',
};

// Only the /stats page. `img-src data:` lets the tab show the page's own favicon, an inline data: SVG (Kostas,
// 2026-11-30, TEL-392); the page still loads nothing from anywhere else. No other route sends this header.
const PAGE_HEADERS = {
  ...PRIVATE_HEADERS,
  'Content-Type': 'text/html; charset=utf-8',
  'Content-Security-Policy': "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'",
};

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { ...PRIVATE_HEADERS, 'Content-Type': 'application/json; charset=utf-8', ...extra } });

// -> Response for /stats and /api/admin/counts, or null for any other path.
// TEL-403 (index.js rate limiter): `blocked()` says, recording nothing, whether this caller already has too many wrong
// tokens; it is asked before the token is compared, so a blocked caller gets 429 without a comparison, even with the right
// token. `failed()` records one wrong token. A right token and a 429 record nothing, so loading the page often is fine.
export async function adminRoute(request, env, { blocked = () => false, failed = () => {}, now = Date.now() } = {}) {
  const { pathname } = new URL(request.url);
  if (pathname !== '/stats' && pathname !== '/api/admin/counts') return null;
  if (request.method !== 'GET') return json({ error: 'not_found' }, 404);
  if (pathname === '/stats') return new Response(STATS_HTML, { headers: PAGE_HEADERS });

  if (!env.STATS_TOKEN || !env.COUNTERS) return json({ error: 'stats_unavailable' }, 503);
  if (blocked()) return json({ error: 'rate_limited' }, 429, { 'Retry-After': '600' });
  if (!(await tokenMatches(bearer(request), env.STATS_TOKEN))) {
    failed();
    return json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' });
  }
  return json(summarizeCounts(await readCounts(env), now));
}
