// Synthetic live data for ?demo. Deterministic from the clock: every route runs trips at a fixed headway
// (10–25 min, from a hash of the route code); a trip is one vehicle (stable vehicleCode) passing the
// stops in route order, so the same vehicle shows up at successive stops with increasing ETAs.
// Trips already underway and within LIVE_HORIZON_SEC are live (position interpolated between stops);
// the rest are scheduled (no coordinates). Output goes through normalizeLive, i.e. the real shape.
import { normalizeLive, noServiceResult } from './arrivals.js';
import { dataDir } from './cities.js';

const LIVE_HORIZON_SEC = 20 * 60; // live only when the bus is on its way and this close
const LOOKAHEAD_SEC = 60 * 60;
const MAX_PER_ROUTE = 3;
const MAX_VEHICLES = 16;
const DEFAULT_SPEED = 5.5; // m/s incl. dwell, only for legs without data

let model = null; // { routes: Route[], byStop: Map<stopCode, {r, i}[]> }
let loading = null;

const hash = (s) => {
  let x = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { x ^= s.charCodeAt(i); x = Math.imul(x, 0x01000193); }
  return x >>> 0;
};

const meters = (a, b) => {
  const dy = (b.lat - a.lat) * 110540;
  const dx = (b.lng - a.lng) * 111320 * Math.cos((a.lat * Math.PI) / 180);
  return Math.hypot(dx, dy);
};

// Fallback when routes.json has no order: nearest-neighbour chain from the stop farthest from the centroid.
function chain(pts) {
  if (pts.length < 2) return pts;
  const c = { lat: pts.reduce((s, p) => s + p.lat, 0) / pts.length, lng: pts.reduce((s, p) => s + p.lng, 0) / pts.length };
  let cur = pts.reduce((best, p) => (meters(c, p) > meters(c, best) ? p : best), pts[0]);
  const left = new Set(pts);
  const out = [];
  while (cur) {
    out.push(cur);
    left.delete(cur);
    let next = null;
    let nd = Infinity;
    for (const p of left) { const d = meters(cur, p); if (d < nd) { nd = d; next = p; } }
    cur = next;
  }
  return out;
}

// raw: { stops: stops.json array, lines: lines.json array, routes?: routes.json (whole file or its `routes` map) }
function build({ stops, lines, routes }) {
  const stopByCode = new Map();
  for (const s of stops || []) stopByCode.set(String(s.code), { code: String(s.code), lat: Number(s.latitude), lng: Number(s.longitude) });
  const ordered = (routes && routes.routes) || routes || {};
  const onRoute = new Map(); // routeCode -> stops serving it (unordered)
  for (const s of stops || []) for (const rc of s.routeCodes || []) (onRoute.get(String(rc)) || onRoute.set(String(rc), []).get(String(rc))).push(stopByCode.get(String(s.code)));
  const names = new Map(); // routeCode -> { lineCode, name }
  const lineByCode = new Map();
  for (const l of lines || []) {
    lineByCode.set(String(l.code), l);
    for (const r of l.routes || []) names.set(String(r.code), { lineCode: String(l.code), name: r.name });
  }
  for (const r of Object.values(ordered)) if (!names.has(String(r.code))) names.set(String(r.code), { lineCode: String(r.lineCode ?? ''), name: r.name });

  const out = [];
  for (const [code, meta] of names) {
    const o = ordered[code];
    let pts = [];
    let off = [];
    if (o && Array.isArray(o.stops) && o.stops.length >= 2) {
      // Offsets first, then drop unknown stops, so legs stay right when a stop is missing.
      let t = 0;
      o.stops.forEach((sc, i) => {
        if (i > 0) { const leg = Number(o.legSec && o.legSec[i - 1]); t += Number.isFinite(leg) && leg > 0 ? leg : 45; }
        const s = stopByCode.get(String(sc));
        if (s) { pts.push(s); off.push(t); }
      });
    }
    if (pts.length < 2) {
      pts = chain(onRoute.get(code) || []);
      off = [];
      let t = 0;
      pts.forEach((p, i) => { if (i > 0) t += Math.max(20, meters(pts[i - 1], p) / DEFAULT_SPEED + 15); off.push(t); });
    }
    if (pts.length < 2) continue;
    const line = lineByCode.get(meta.lineCode) || {};
    const headwaySec = (10 + (hash(code) % 16)) * 60;
    out.push({
      code, lineCode: meta.lineCode, lineName: line.name ?? '', routeName: meta.name ?? '',
      color: line.color ?? null, textColor: line.textColor ?? null, borderColor: line.borderColor ?? null,
      pts, off, headwaySec, phaseSec: (hash(`${code}:phase`) % (headwaySec / 60)) * 60,
    });
  }
  const byStop = new Map();
  for (const r of out) r.pts.forEach((p, i) => (byStop.get(p.code) || byStop.set(p.code, []).get(p.code)).push({ r, i }));
  return { routes: out, byStop };
}

// For tests, and to inject data without fetch.
export function _setDemoData(raw) { model = raw ? build(raw) : null; loading = null; return model; }
export const demoRoutes = () => (model ? model.routes : []);

// Browser: load stops/lines/routes (routes.json is optional). Resolves true when demoLive can answer.
export function demoReady() {
  if (model) return Promise.resolve(true);
  if (!loading) {
    const get = async (u, optional) => {
      try { const r = await fetch(u); if (!r.ok) throw new Error(r.status); return await r.json(); } catch (e) { if (optional) return null; throw e; }
    };
    const dir = dataDir(); // the active city's data; a city without routes.json falls back to chained stops
    loading = Promise.all([get(dir + 'stops.json'), get(dir + 'lines.json'), get(dir + 'routes.json', true)])
      .then(([stops, lines, routes]) => { model = build({ stops, lines, routes }); return true; })
      .catch(() => { loading = null; return false; });
  }
  return loading;
}

const ymd = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
function tripId(routeCode, depMs) {
  const p = Object.fromEntries(ymd.formatToParts(new Date(depMs)).map((x) => [x.type, x.value]));
  return `${p.year}${p.month}${p.day}_${routeCode}_0000100_${p.hour}_${p.minute}`;
}

function position(r, elapsedSec) {
  let j = 0;
  while (j + 2 < r.off.length && r.off[j + 1] <= elapsedSec) j++;
  const span = r.off[j + 1] - r.off[j];
  const f = span > 0 ? Math.min(1, Math.max(0, (elapsedSec - r.off[j]) / span)) : 0;
  const a = r.pts[j];
  const b = r.pts[j + 1];
  return { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f };
}

// ?demo=late (TEL-514): when step by step starts, the buses of the trip's first line fall behind, up to 12 minutes within
// the first minute, so «late», a lost change and the other routes can be seen.
let late = null; // { route, from }
export function demoLate(route, now = Date.now(), search = globalThis.location?.search || '') {
  if (route && !late && new URLSearchParams(search).get('demo') === 'late') late = { route: String(route), from: now };
}
const lateMs = (route, now) => (late?.route === route ? Math.min(12 * 60000, Math.max(0, now - late.from) * 12) : 0);

// Same shape as fetchLive's LiveResult. Returns null until demoReady() has resolved true.
export function demoLive(code, now = Date.now()) {
  if (!model) return null;
  const occ = model.byStop.get(String(code));
  if (!occ) return noServiceResult(now);
  const raw = [];
  for (const { r, i } of occ) {
    const behind = lateMs(r.code, now);
    const H = r.headwaySec * 1000;
    const arrOff = r.off[i] * 1000;
    let k = Math.ceil((now - behind - r.phaseSec * 1000 - arrOff) / H);
    for (let n = 0; n < MAX_PER_ROUTE; n++, k++) {
      const dep = r.phaseSec * 1000 + k * H;
      const eta = Math.max(0, Math.round((dep + arrOff + behind - now) / 1000));
      if (eta > LOOKAHEAD_SEC) break;
      const live = dep <= now && eta <= LIVE_HORIZON_SEC;
      const pos = live ? position(r, Math.max(0, now - dep - behind) / 1000) : null;
      raw.push({
        lineCode: r.lineCode, lineName: r.lineName, routeCode: r.code, routeName: r.routeName,
        latitude: pos ? pos.lat.toFixed(6) : '0', longitude: pos ? pos.lng.toFixed(6) : '0',
        departureMins: Math.floor(eta / 60), departureSeconds: eta % 60,
        vehicleCode: tripId(r.code, dep), lineColor: r.color, lineTextColor: r.textColor, borderColor: r.borderColor,
      });
    }
  }
  const res = normalizeLive({ vehicles: raw }, now);
  res.vehicles = res.vehicles.slice(0, MAX_VEHICLES);
  return res.vehicles.length ? res : noServiceResult(now);
}

// The trip when no bus comes soon, for ?demo=nobus (the next one in about 6 hours), nobus-walk (the same, and on foot)
// and nobus-last (no other today). Any other address gets the plan's own result back.
export function demoTrip(res, now = Date.now(), search = globalThis.location?.search || '') {
  const mode = new URLSearchParams(search).get('demo') || '';
  const legs = res?.itineraries?.[0]?.legs;
  if (!/^nobus(-walk|-last)?$/.test(mode) || !legs) return res;
  const at = Math.floor(now / 60000) * 60000 + 374 * 60000;
  const nextBus = mode === 'nobus-last' ? null : { at, lineCode: '601', boardName: 'Ερμού', boardIndex: 0, arriveAt: at + 27 * 60000 };
  const out = { ...res, reason: 'no-bus-now', nextBus, itineraries: [] };
  if (mode !== 'nobus-walk') return out;
  const from = legs[0].from, to = legs.at(-1).to;
  const m = Math.round(meters(from, to) * 1.3), seconds = Math.round(m / 1.3);
  const arriveAt = now + seconds * 1000;
  out.itineraries = [{
    id: 'walk', kind: 'walk', transfers: 0, status: 'ok', leaveAt: now, leaveInSec: 0, leaveSource: null, arriveAt, arriveSource: 'estimated',
    legs: [{ kind: 'walk', from, to, seconds, meters: m, geometry: null, source: 'estimate', startAt: now, endAt: arriveAt }],
    confidence: 1, estimated: false, liveError: false, next: null, missed: null, transfer: null, bufferSec: 0,
  }];
  return out;
}
