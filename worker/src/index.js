import { normalizeLive, noServiceResult } from '../../web/js/arrivals.js';
import { StatsBase, StatsError, recordStats, readStats, validCode } from './stats.js';
import { parseRoute } from './routes.js';
import { CountersBase, MAX_ADD, recordCount, recordCounts } from './counters.js';
import { adminRoute } from './admin.js';
import { corsOriginFor, isAllowedOrigin, isPatternOrigin } from './origin.js';
import { CLEAN_KEY, MAX_REPORT_BYTES, ForwardError, cleanReports, forwardReport, takeDailySlot } from './report.js';
import { validateReport, isHoneypot } from '../../web/js/report.js';
import { CITIES, DEFAULT_CITY, apiBase, isCity } from '../../web/js/cities.js';
import { versionBody } from './version.js';
import { slackEventsRoute } from './slack-events.js';
import { UPSTREAM_TIMEOUT_MS, FAIL_TTL_S, APP_METRICS } from './constants.js';
import { ReminderBase, alertCity, newAlertId, validReminder } from './reminder.js';
import { validGetoff } from './getoff.js';
import { vapidKeys } from './webpush.js';

const TOKEN_MARGIN_MS = 5 * 60 * 1000;

class UpstreamError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

// JWT payload is base64url JSON; we only need exp (seconds).
function jwtExp(token) {
  const b64 = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  const exp = JSON.parse(atob(padded)).exp;
  if (!Number.isFinite(exp)) throw new Error('no exp');
  return exp;
}

// The city table is a whitelist: an id (or object) that is not in it never reaches fetch().
function cityOf(city) {
  const id = typeof city === 'string' ? city : city?.id;
  if (!isCity(id)) throw new UpstreamError('unknown city', 404);
  return CITIES[id];
}

// One token per city (KV `token/{city}`), scraped from that city's own page.
async function getToken(env, city, { force = false } = {}) {
  if (!force) {
    const saved = await env.KV.get(`token/${city.id}`, 'json');
    if (saved && saved.token && saved.exp * 1000 >= Date.now() + TOKEN_MARGIN_MS) {
      return saved.token;
    }
  }
  return refreshToken(env, city);
}

// TEL-399: one scrape of the city page at a time per isolate; callers that arrive meanwhile share it.
const refreshing = new Map();
function refreshToken(env, city) {
  let p = refreshing.get(city.id);
  if (!p) {
    p = scrapeToken(env, city).finally(() => refreshing.delete(city.id));
    refreshing.set(city.id, p);
  }
  return p;
}

async function scrapeToken(env, city) {
  let res, html;
  try {
    res = await fetch(city.page, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
    html = await res.text();
  } catch {
    throw new UpstreamError('token fetch failed');
  }
  const m = html.match(/const token = '([^']+)'/);
  if (!res.ok || !m) throw new UpstreamError('token not found');
  const token = m[1];
  let exp;
  try {
    exp = jwtExp(token);
  } catch {
    throw new UpstreamError('token undecodable');
  }
  const left = exp - Math.floor(Date.now() / 1000);
  // A token that has already expired is never stored or used.
  if (left <= 0) throw new UpstreamError('token expired');
  // TEL-148: the page may still hand out the same (or an older) token near its expiry. Never replace a stored token
  // with one that expires sooner; log the exp of each scrape (a date, not the token) so the logs answer TEL-148.
  const saved = await env.KV.get(`token/${city.id}`, 'json').catch(() => null);
  console.log(`token/${city.id}: scraped exp ${exp}, stored exp ${saved?.exp ?? 'none'}`);
  if (saved?.token && Number.isFinite(saved.exp) && saved.exp > exp) return token;
  try {
    await env.KV.put(`token/${city.id}`, JSON.stringify({ token, exp }), { expirationTtl: Math.max(60, left) });
  } catch (err) {
    // KV full or down: the token still works for this request, the next one scrapes again.
    console.error(`token/${city.id}: KV put failed: ${err.message}`);
  }
  return token;
}

// TEL-149: the cron trigger (wrangler.toml [triggers]) renews each city's token before it expires, so no user waits
// for a scrape and /health always shows a real expiry for both cities. Only the city page is fetched, never the API,
// and only when the stored token has under TOKEN_RENEW_MS left (about once per 48 h per city). Returns, per city,
// what it did: 'kept' | 'renewed' | 'failed'.
const TOKEN_RENEW_MS = 6 * 60 * 60 * 1000;
export async function renewTokens(env, now = Date.now()) {
  const out = {};
  for (const city of Object.values(CITIES)) {
    try {
      const saved = await env.KV.get(`token/${city.id}`, 'json');
      if (saved?.token && saved.exp * 1000 >= now + TOKEN_RENEW_MS) {
        out[city.id] = 'kept';
        continue;
      }
      await refreshToken(env, city);
      out[city.id] = 'renewed';
    } catch (err) {
      console.error(`token/${city.id}: renew failed: ${err?.message}`);
      out[city.id] = 'failed';
    }
  }
  return out;
}

async function call(city, path, headers) {
  try {
    return await fetch(apiBase(city) + path, { headers, signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS) });
  } catch {
    throw new UpstreamError('fetch failed');
  }
}

// opts.notFound: if set, an upstream 404 resolves to that value instead of throwing.
async function upstream(env, city, path, opts = {}) {
  let token = await getToken(env, city);
  let res = await call(city, path, { Authorization: `Bearer ${token}` });
  if (res.status === 401 || res.status === 403) {
    token = await getToken(env, city, { force: true });
    res = await call(city, path, {
      Authorization: `Bearer ${token}`,
      Referer: new URL('/', city.page).href,
    });
  }
  if (res.status === 404 && 'notFound' in opts) return opts.notFound;
  let text;
  try {
    text = await res.text();
  } catch {
    throw new UpstreamError('upstream body failed');
  }
  // Upstream has been seen answering 200 with an empty body.
  if (!res.ok || !text.trim()) throw new UpstreamError(`upstream ${res.status}`);
  try {
    return JSON.parse(text);
  } catch {
    throw new UpstreamError('upstream bad json');
  }
}

// ALLOWED_ORIGIN (see origin.js): an allowed Origin is echoed back; anything else gets no Access-Control-Allow-Origin.
function corsOrigin(env, request) {
  return corsOriginFor(env, request.headers.get('Origin'));
}

function headers(cors, extra = {}) {
  return {
    'Content-Type': 'application/json; charset=utf-8',
    ...(cors ? { 'Access-Control-Allow-Origin': cors } : {}),
    Vary: 'Origin',
    'Access-Control-Expose-Headers': 'X-Cache',
    ...extra,
  };
}

function json(cors, data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), { status, headers: headers(cors, extra) });
}

// TEL-435: caches.default is shared by every worker on the same zone (staging-api and api.projectcodehq.com), so
// each worker writes under its own namespace: var CACHE_NS in wrangler.toml, "prod" when it is not set.
export function cacheKey(env, key) {
  const ns = (env && env.CACHE_NS) || 'prod';
  return new Request(`https://patra-bus.cache/${ns}/${key}`);
}

// Serves from caches.default or builds via produce() -> JSON string. Returns { body, hit }.
// The cached copy carries max-age. If the Cache API is unusable (seen as a risk inside Durable
// Objects) a short KV memo with the same TTL keeps the per-stop floor.
// opts.kv === false (the Reminder Durable Object, TEL-488): no KV fallback, so a Cache API that throws there can never
// spend KV's daily writes, which the token needs; the answer is then simply not cached.
async function cachedBody(env, ctx, key, ttl, produce, opts = {}) {
  const ck = cacheKey(env, key);
  let viaKv = false;
  try {
    const hit = await caches.default.match(ck);
    if (hit) return { body: await hit.text(), hit: true };
  } catch {
    if (opts.kv === false) return { body: await produce(), hit: false };
    viaKv = true;
    const memo = await env.KV.get(`memo/${key}`, 'json');
    if (memo && Date.now() - memo.t < ttl * 1000) return { body: memo.body, hit: true };
  }
  const body = await produce();
  ctx.waitUntil(
    viaKv
      ? env.KV.put(`memo/${key}`, JSON.stringify({ t: Date.now(), body }), { expirationTtl: 60 })
      : caches.default.put(
          ck,
          new Response(body, {
            headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': `public, max-age=${ttl}` },
          }),
        ),
  );
  return { body, hit: false };
}

// The response to the browser is no-store.
async function cached(cors, ctx, key, ttl, produce, env) {
  const { body, hit } = await cachedBody(env, ctx, key, ttl, produce);
  return new Response(body, {
    headers: headers(cors, { 'Cache-Control': 'no-store', 'X-Cache': hit ? 'HIT' : 'MISS' }),
  });
}

// The one live path: used by /api/{city}/live/:code, so the 15 s per-stop cache is shared. Stop codes collide across cities, hence the city in the key.
// opts.kv === false: no KV fallback (see cachedBody); used by the Reminder Durable Object.
export async function liveBody(env, ctx, city, code, opts = {}) {
  const c = cityOf(city);
  const failKey = `fail/live/${c.id}/${code}`;
  if (await failMarked(env, failKey, opts)) throw new UpstreamError('upstream failed recently');
  let called = false; // true once this request really asks citybus.gr (cache MISS)
  return cachedBody(env, ctx, `live/${c.id}/${code}`, 15, async () => {
    called = true;
    // 404 = nothing scheduled for this stop right now: a normal answer, cached like any other.
    const raw = await upstream(env, c, `/stops/live/${code}`, { notFound: null });
    const now = Date.now();
    const result = raw === null ? noServiceResult(now) : normalizeLive(raw, now);
    // Stats feed on real upstream answers only (this runs on cache MISS), off the response path.
    if (raw !== null) ctx.waitUntil(recordStats(env, c.id, code, result));
    ctx.waitUntil(recordCounts(env, c.id, answerCounts(result), now));
    return JSON.stringify(result);
  }, opts).catch((err) => {
    if (err instanceof UpstreamError) ctx.waitUntil(markFail(env, failKey, opts));
    // One call, one failure: a 401/403 retry that fails again is still one (TEL-396). Hits and the failure marker
    // never get here with `called` set, so they are never counted.
    if (called) ctx.waitUntil(recordCounts(env, c.id, { upstream: 1, upstream_fail: 1 }));
    throw err;
  });
}

// TEL-396 data-quality counters for one good upstream answer (a 404 "no service" included): one call, and the
// arrivals the app gets, split live / scheduled after duplicates are dropped. Only the city goes with them
// (CLAUDE.md rule 4): no stop, line or vehicle code. One Durable Object request per cache MISS.
export const answerCounts = (result) => {
  const live = result.vehicles.filter((v) => v.live).length;
  const cap = (n) => Math.min(n, MAX_ADD); // a freak answer must not get the whole event refused
  return { upstream: 1, live_arr: cap(live), sched_arr: cap(result.vehicles.length - live) };
};

// TEL-399 negative cache: a short marker per stop after an upstream failure (5xx, empty body, bad JSON,
// timeout, no token), so a broken citybus gets fewer calls, not more. Same Cache API / KV fallback as cachedBody.
async function failMarked(env, key, opts = {}) {
  try {
    return Boolean(await caches.default.match(cacheKey(env, key)));
  } catch {
    if (opts.kv === false) return false;
    try {
      const t = await env.KV.get(`memo/${key}`, 'json');
      return Boolean(t) && Date.now() - t < FAIL_TTL_S * 1000;
    } catch {
      return false;
    }
  }
}

async function markFail(env, key, opts = {}) {
  try {
    await caches.default.put(
      cacheKey(env, key),
      new Response('1', { headers: { 'Cache-Control': `public, max-age=${FAIL_TTL_S}` } }),
    );
  } catch {
    if (opts.kv === false) return;
    try {
      await env.KV.put(`memo/${key}`, JSON.stringify(Date.now()), { expirationTtl: 60 });
    } catch {
      // Nothing to do: the next request simply asks upstream again.
    }
  }
}

export class Stats extends StatsBase {}

export class Counters extends CountersBase {}

// TEL-488: arrival reminders (CLAUDE.md rules 4 and 6, Push). The object asks for live answers the same way the app
// does, through liveBody and its 15 s cache key; without the KV fallback (see cachedBody).
export class Reminder extends ReminderBase {
  async live(city, code, ctx) {
    return JSON.parse((await liveBody(this.env, ctx, city, code, { kv: false })).body);
  }
}

// Best-effort abuse brake: per isolate, so not global, but it stops a single client hammering one edge.
const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_MAX = 12;
const REPORT_RATE_MAX = 3; // problem reports are rare and each one lands in a human's inbox
const recent = new Map(); // bucket:ip -> timestamps (memory only, never forwarded anywhere)
// TEL-402 (CLAUDE.md rule 4): every check first drops the IPs with no request in the last 10 minutes, so an IP stays in
// memory only while it has one, until the next check after that, or until this isolate stops. Timestamps are pushed in
// order, so the last one is the newest.
function sweep(now) {
  for (const [k, list] of recent) if (!list.length || now - list[list.length - 1] >= RATE_WINDOW_MS) recent.delete(k);
}
export function rateLimited(ip, now, max = RATE_MAX) {
  sweep(now);
  const list = (recent.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (list.length >= max) { recent.set(ip, list); return true; }
  list.push(now);
  recent.set(ip, list);
  if (recent.size > 5000) recent.delete(recent.keys().next().value);
  return false;
}
// TEL-403: the same check as rateLimited(), but it records nothing: an IP that is not in memory is not added. For the
// stats page, which asks this before it compares the token and records only wrong tokens (with rateLimited()).
export function rateBlocked(ip, now, max = RATE_MAX) {
  sweep(now);
  return (recent.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS).length >= max;
}
// TEL-402: Cloudflare's Rate Limiting binding (wrangler.toml [[ratelimits]]): approximate, per Cloudflare location, but
// shared by every isolate there, unlike `recent` above. Key = route + IP, never stored or logged by us. No binding (tests,
// local) or an error -> the request passes: the in-memory limit and the daily cap still apply.
async function edgeLimited(binding, key) {
  if (!binding) return false;
  try {
    return !(await binding.limit({ key })).success;
  } catch {
    console.error('ratelimit failed');
    return false;
  }
}
export const rateMemoryKeys = () => [...recent.keys()]; // for tests: what the in-memory limiter holds right now
const ipOf = (request) => request.headers.get('CF-Connecting-IP') || 'local';

// A browser on another site can fire a POST at us (CORS only stops it reading the answer): refuse its Origin outright.
// Requests without an Origin (curl, the app's own native webview) pass; the rate limit and daily cap cover those.
function originAllowed(env, request) {
  const origin = request.headers.get('Origin');
  return !origin || isAllowedOrigin(env, origin);
}

// TEL-415: read the body as text but stop once it passes `max` bytes, so a chunked upload with no Content-Length is not
// read in full before the size check. Returns null when too large.
export async function readBodyCapped(request, max) {
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      try { await reader.cancel(); } catch { /* already closed */ }
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) { all.set(c, at); at += c.byteLength; }
  return new TextDecoder().decode(all);
}

// POST /api/report: problem report -> Notion. Order matters: cheap refusals first, the honeypot answers like a success.
async function reportRoute(request, env, cors) {
  if (request.method !== 'POST') return json(cors, { error: 'not_found' }, 404);
  if (!originAllowed(env, request)) return json(cors, { error: 'forbidden' }, 403);
  // Only application/json: a cross-site form or text/plain POST cannot carry it without a CORS preflight, which we refuse.
  if (!/^application\/json\b/i.test(request.headers.get('Content-Type') || '')) return json(cors, { error: 'bad_request', field: 'content-type' }, 415);
  if (!env.NOTION_TOKEN || !env.NOTION_DB_ID) return json(cors, { error: 'report_unavailable' }, 503);
  if (Number(request.headers.get('Content-Length')) > MAX_REPORT_BYTES) return json(cors, { error: 'too_large' }, 413);
  const now = Date.now();
  if (rateLimited(`report:${request.headers.get('CF-Connecting-IP') || 'local'}`, now, REPORT_RATE_MAX)) {
    return json(cors, { error: 'rate_limited' }, 429, { 'Retry-After': '600' });
  }
  if (await edgeLimited(env.REPORT_LIMIT, `report:${ipOf(request)}`)) return json(cors, { error: 'rate_limited' }, 429, { 'Retry-After': '60' });
  const body = await readBodyCapped(request, MAX_REPORT_BYTES);
  if (body === null) return json(cors, { error: 'too_large' }, 413);
  let raw;
  try {
    raw = JSON.parse(body);
  } catch {
    return json(cors, { error: 'bad_request', field: 'json' }, 400);
  }
  if (isHoneypot(raw)) return json(cors, { ok: true }, 200, { 'Cache-Control': 'no-store' }); // looks sent, goes nowhere
  const v = validateReport(raw);
  if (!v.ok) return json(cors, { error: 'bad_request', field: v.error }, 400);
  if (!(await takeDailySlot(env, now))) return json(cors, { error: 'rate_limited' }, 429, { 'Retry-After': '3600' });
  try {
    await forwardReport(env, v.value, now, undefined, { preview: isPatternOrigin(env, request.headers.get('Origin')) });
  } catch (err) {
    console.error(`/api/report: ${err instanceof ForwardError ? err.message : 'forward failed'}`); // status only, never the content
    return json(cors, { error: 'forward_failed' }, 502, { 'Cache-Control': 'no-store' });
  }
  await recordCount(env, 'feedback', v.value.diag?.city, now); // anonymous daily total, see counters.js
  return json(cors, { ok: true }, 200, { 'Cache-Control': 'no-store' });
}

const MAX_COUNT_BYTES = 200;
const COUNT_RATE_MAX = 20;
const DEV_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

// POST /api/count {metric, city}: +1 on today's anonymous counter (CLAUDE.md rule 4). Nothing else in the request is
// read or kept. Previews and localhost get the same 204 without counting, so our own testing stays out of the numbers.
async function countRoute(request, env, cors) {
  if (request.method !== 'POST') return json(cors, { error: 'not_found' }, 404);
  if (!originAllowed(env, request)) return json(cors, { error: 'forbidden' }, 403);
  if (!/^application\/json\b/i.test(request.headers.get('Content-Type') || '')) return json(cors, { error: 'bad_request', field: 'content-type' }, 415);
  // TEL-402: a declared size too big is refused before the rate limit and before the body is read, like /api/report.
  if (Number(request.headers.get('Content-Length')) > MAX_COUNT_BYTES) return json(cors, { error: 'too_large' }, 413);
  if (rateLimited(`count:${request.headers.get('CF-Connecting-IP') || 'local'}`, Date.now(), COUNT_RATE_MAX)) {
    return json(cors, { error: 'rate_limited' }, 429, { 'Retry-After': '600' });
  }
  if (await edgeLimited(env.COUNT_LIMIT, `count:${ipOf(request)}`)) return json(cors, { error: 'rate_limited' }, 429, { 'Retry-After': '60' });
  const body = await readBodyCapped(request, MAX_COUNT_BYTES);
  if (body === null) return json(cors, { error: 'too_large' }, 413);
  let raw;
  try {
    raw = JSON.parse(body);
  } catch {
    return json(cors, { error: 'bad_request', field: 'json' }, 400);
  }
  if (!APP_METRICS.includes(raw?.metric)) return json(cors, { error: 'bad_request', field: 'metric' }, 400);
  if (!isCity(raw.city)) return json(cors, { error: 'bad_request', field: 'city' }, 400);
  const origin = request.headers.get('Origin') || '';
  if (!isPatternOrigin(env, origin) && !DEV_ORIGIN.test(origin)) await recordCount(env, raw.metric, raw.city);
  return new Response(null, { status: 204, headers: headers(cors, { 'Cache-Control': 'no-store' }) });
}

const MAX_PUSH_BYTES = 2048; // a subscription endpoint (up to 1024) and its keys, with the alert's few fields
const PUSH_RATE_MAX = 30;
const reminderStub = (env, city) => env.REMINDER.get(env.REMINDER.idFromName(city));

// TEL-488 Web Push (CLAUDE.md rules 4 and 6, Push). Three routes; every other /api/push/* (the paths of the push
// removed in TEL-256, which old installs may still call) stays 404, which they read as done.
//   GET    /api/push/vapid          -> {publicKey}, the VAPID key the app subscribes with
//   POST   /api/push/reminder       -> 201 {id, expiresAt}: one notification when the bus is `minutes` away
//   POST   /api/push/getoff         -> 201 {id, expiresAt}: «κατέβα», at most two (N-2, N-1); 409 too_close (PR C)
//   DELETE /api/push/{city}.{hex32} -> 204, also when the alert was already sent, expired or never existed
// Without the VAPID secrets (or the Reminder binding) the first two answer 503; cancelling never needs them.
// Nothing here is logged but the error's name: no IP, endpoint, stop, route or alert id (CLAUDE.md rule 4).
async function pushRoute(request, env, cors, pathname) {
  const rest = pathname.slice('/api/push/'.length);
  const kind = request.method === 'GET' && rest === 'vapid' ? 'vapid'
    : request.method === 'POST' && (rest === 'reminder' || rest === 'getoff') ? rest
      : request.method === 'DELETE' && alertCity(rest) ? 'cancel'
        : null;
  if (!kind) return json(cors, { error: 'not_found' }, 404);
  const nc = { 'Cache-Control': 'no-store' };
  if (!originAllowed(env, request)) return json(cors, { error: 'forbidden' }, 403, nc);
  if (kind === 'reminder' || kind === 'getoff') {
    if (!/^application\/json\b/i.test(request.headers.get('Content-Type') || '')) return json(cors, { error: 'bad_request', field: 'content-type' }, 415, nc);
    if (Number(request.headers.get('Content-Length')) > MAX_PUSH_BYTES) return json(cors, { error: 'too_large' }, 413, nc);
  }
  // Rate limit by IP (CLAUDE.md rule 4, TEL-402): in memory, then Cloudflare's binding. The IP is used only as a key.
  if (rateLimited(`push:${ipOf(request)}`, Date.now(), PUSH_RATE_MAX)) return json(cors, { error: 'rate_limited' }, 429, { ...nc, 'Retry-After': '600' });
  if (await edgeLimited(env.PUSH_LIMIT, `push:${ipOf(request)}`)) return json(cors, { error: 'rate_limited' }, 429, { ...nc, 'Retry-After': '60' });

  if (kind === 'cancel') {
    if (env.REMINDER) {
      try {
        const res = await reminderStub(env, alertCity(rest)).fetch('https://reminder/cancel', { method: 'POST', body: JSON.stringify({ id: rest }) });
        if (!res.ok) throw new Error(`status ${res.status}`);
      } catch (err) {
        console.error(`/api/push: cancel failed: ${err?.name || 'Error'}`);
        return json(cors, { error: 'push_unavailable' }, 503, nc); // the app may try again; the alert ends in 90' anyway
      }
    }
    return new Response(null, { status: 204, headers: headers(cors, nc) });
  }

  const keys = await vapidKeys(env);
  if (!keys || !env.VAPID_SUBJECT || !env.REMINDER) return json(cors, { error: 'push_unavailable' }, 503, nc);
  if (kind === 'vapid') return json(cors, { publicKey: keys.publicKey }, 200, nc);

  const body = await readBodyCapped(request, MAX_PUSH_BYTES);
  if (body === null) return json(cors, { error: 'too_large' }, 413, nc);
  let raw;
  try {
    raw = JSON.parse(body);
  } catch {
    return json(cors, { error: 'bad_request', field: 'json' }, 400, nc);
  }
  const v = kind === 'getoff' ? validGetoff(raw) : validReminder(raw);
  if (!v.ok) return json(cors, { error: 'bad_request', field: v.field }, 400, nc);
  let res;
  try {
    res = await reminderStub(env, v.value.city).fetch('https://reminder/add', {
      method: 'POST', body: JSON.stringify({ ...v.value, id: newAlertId(v.value.city) }),
    });
  } catch (err) {
    console.error(`/api/push: add failed: ${err?.name || 'Error'}`);
    return json(cors, { error: 'push_unavailable' }, 503, nc);
  }
  const out = await res.json().catch(() => ({ error: 'push_unavailable' }));
  if (res.status === 201) return json(cors, { id: out.id, expiresAt: out.expiresAt }, 201, nc);
  // too_close (409): the bus is already past N-1, so the destination is the next stop and there is nothing to send.
  const known = { too_many: 429, push_full: 503, too_close: 409 };
  if (Object.hasOwn(known, out.error) && known[out.error] === res.status) return json(cors, { error: out.error }, res.status, nc);
  return json(cors, { error: 'push_unavailable' }, 503, nc);
}

export default {
  async fetch(request, env, ctx) {
    const cors = corsOrigin(env, request);
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...(cors ? { 'Access-Control-Allow-Origin': cors } : {}),
          Vary: 'Origin',
          'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
          'Access-Control-Allow-Headers': 'Content-Type',
          'Access-Control-Max-Age': '86400',
        },
      });
    }

    const { pathname } = new URL(request.url);
    try {
      if (pathname === '/api/report') return await reportRoute(request, env, cors);
      if (pathname === '/api/count') return await countRoute(request, env, cors);
      // TEL-480: Slack → wake Kostas's Slack check. Server to server: no CORS on purpose.
      if (pathname === '/api/slack/events') return await slackEventsRoute(request, env, ctx);
      // Private stats: no CORS headers on purpose, so no other site can read the answer.
      const adminKey = `admin:${request.headers.get('CF-Connecting-IP') || 'local'}`;
      const admin = await adminRoute(request, env, {
        blocked: () => rateBlocked(adminKey, Date.now(), REPORT_RATE_MAX),
        failed: () => { rateLimited(adminKey, Date.now(), REPORT_RATE_MAX); },
      });
      if (admin) return admin;
      // TEL-488: Web Push again, on new paths (pushRoute). The old paths of TEL-256 stay 404 with CORS, so old installs
      // empty their cancel lists instead of retrying. OPTIONS above allows DELETE for both.
      if (pathname.startsWith('/api/push/')) return await pushRoute(request, env, cors, pathname);
      if (request.method !== 'GET') return json(cors, { error: 'not_found' }, 404);

      if (pathname === '/health') {
        const cities = {};
        for (const id of Object.keys(CITIES)) cities[id] = { tokenExp: (await env.KV.get(`token/${id}`, 'json'))?.exp ?? null };
        // tokenTimer (TEL-149): this worker renews tokens on a timer, so the health check may alert on a missing one.
        // reportClean: the last daily run that deletes reports past 12 months (report.js), null before the first one.
        const reportClean = await env.KV.get(CLEAN_KEY, 'json');
        return json(cors, { ok: true, tokenExp: cities[DEFAULT_CITY]?.tokenExp ?? null, cities, tokenTimer: true, reportClean, now: Date.now() });
      }
      if (pathname === '/version') return json(cors, versionBody(env), 200, { 'Cache-Control': 'no-store' });
      const route = parseRoute(pathname);
      if (!route) return json(cors, { error: 'not_found' }, 404);
      const c = CITIES[route.city];

      if (route.kind === 'live') {
        const { body, hit } = await liveBody(env, ctx, c.id, route.args[0]);
        return new Response(body, {
          headers: headers(cors, { 'Cache-Control': 'no-store', 'X-Cache': hit ? 'HIT' : 'MISS' }),
        });
      }
      if (route.kind === 'stats') {
        const [routeCode, stopCode] = route.args;
        if (!validCode(routeCode) || !validCode(stopCode)) return json(cors, { error: 'bad_request' }, 400);
        const { body, hit } = await cachedBody(env, ctx, `stats/${c.id}/${routeCode}/${stopCode}`, 600, () => readStats(env, c.id, routeCode, stopCode));
        return new Response(body, { headers: headers(cors, { 'Cache-Control': 'public, max-age=600', 'X-Cache': hit ? 'HIT' : 'MISS' }) });
      }
      // stops | lines
      return await cached(cors, ctx, `${c.id}/${route.kind}`, 86400, async () => JSON.stringify(await upstream(env, c, `/${route.kind}`)), env);
    } catch (err) {
      // TEL-404: say which side failed. citybus.gr -> 'upstream' (unchanged); the stats Durable Object ->
      // 'stats_unavailable'; anything else is our own bug -> 'internal' 500 (logged by name only, no body).
      const nc = { 'Cache-Control': 'no-store' };
      if (err instanceof UpstreamError) {
        console.error(`${pathname}: ${err.message}`);
        return json(cors, { error: 'upstream', status: err.status }, err.status, nc);
      }
      if (err instanceof StatsError) {
        console.error(`${pathname}: ${err.message}`);
        return json(cors, { error: 'stats_unavailable', status: 503 }, 503, nc);
      }
      console.error(`${pathname}: internal ${err?.name || 'Error'}: ${err?.message}`);
      return json(cors, { error: 'internal', status: 500 }, 500, nc);
    }
  },

  // Cron trigger (wrangler.toml [triggers]), every 10 min: tokens (TEL-149), and once a day the old reports.
  async scheduled(event, env, ctx) {
    ctx.waitUntil(renewTokens(env));
    ctx.waitUntil(cleanReports(env));
  },
};
