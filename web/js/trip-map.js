// The chosen trip on the map (TEL-295): walking dotted, the bus ride in the line's colour, where you board and get off.
// tripFeatures() is pure (tests); drawTrip() / clearTrip() hand its result to the map API of js/map.js.
// Sends nothing: walk geometry comes with the itinerary (OSRM already answered, js/walk.js), shapes.json is our own file.
import { loadShapes } from './data.js';
import { closestOnPath } from './geo.js';

const MIN_WALK_M = 25; // a shorter walk is not drawn

// ---------------------------------------------------------------- ride geometry (from js/planner.js, before 584c7e2)

const KM_LNG = (lat) => Math.cos((lat * Math.PI) / 180);

// Snap an ordered stop list onto a route polyline so that vertex indexes never decrease
// (dynamic programming; robust for routes that run out and back along the same road).
export function snapStopsToShape(stopsLL, shape) {
  const S = stopsLL.length, V = shape.length;
  if (!S || V < 2) return null;
  const k = KM_LNG(shape[0][1]);
  const d = (s, v) => Math.hypot((s.lng - shape[v][0]) * k, s.lat - shape[v][1]);
  const back = Array.from({ length: S }, () => new Int32Array(V));
  let prev = new Float64Array(V);
  for (let v = 0; v < V; v++) prev[v] = d(stopsLL[0], v);
  for (let s = 1; s < S; s++) {
    const cur = new Float64Array(V);
    let bestU = 0, bestVal = Infinity;
    for (let v = 0; v < V; v++) {
      if (prev[v] < bestVal) { bestVal = prev[v]; bestU = v; }
      back[s][v] = bestU;
      cur[v] = bestVal + d(stopsLL[s], v);
    }
    prev = cur;
  }
  let v = 0;
  for (let i = 1; i < V; i++) if (prev[i] < prev[v]) v = i;
  const idx = new Array(S);
  for (let s = S - 1; s >= 0; s--) { idx[s] = v; if (s) v = back[s][v]; }
  return idx;
}

// [lng,lat][] for the ride between route positions bi..ai; stop coordinates cap both ends.
// Falls back to straight lines through the ordered stops when no shape (or snapping) is available.
export function rideGeometry(route, stopByCode, shape, bi, ai, snapped = null) {
  const pts = route.stops.slice(bi, ai + 1).map((c) => stopByCode.get(c)).filter(Boolean).map((s) => [s.lng, s.lat]);
  if (!shape || shape.length < 2 || pts.length < 2) return pts;
  const all = snapped || snapStopsToShape(route.stops.map((c) => stopByCode.get(c)).map((s) => s || { lat: shape[0][1], lng: shape[0][0] }), shape);
  if (!all || all[ai] <= all[bi]) return pts;
  const line = shape.slice(all[bi], all[ai] + 1);
  return [pts[0], ...line, pts[pts.length - 1]];
}

// ---------------------------------------------------------------- features of one itinerary

const okLL = (c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1]) && !(c[0] === 0 && c[1] === 0);
const okPt = (p) => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && !(p.lat === 0 && p.lng === 0);
const toLL = (p) => [p.lng, p.lat];
const lineFC = (coords) => ({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: coords } }] });
const metersApprox = (a, b) => Math.hypot((a.lng - b.lng) * 111320 * KM_LNG(a.lat), (a.lat - b.lat) * 110540);

// data: { routeByCode, stopByCode, lineByCode, shapes? } → { overlays: [{ id, fc, style }], markers, points }
// Every ride is the app's own blue (Kostas, TEL-178): the line's colour stays on its badge. appColor: false keeps the
// line's colour (no caller does now). stops: the codes to keep on the map (board and get off); passing: the stops a
// ride goes by, drawn as small rings on the line.
export function tripFeatures(it, { routeByCode, stopByCode, lineByCode, shapes, appColor = true } = {}) {
  const overlays = [], markers = [], points = [], stops = new Set(), passing = [], legOf = []; // legOf[i] = the leg of overlay i
  const legs = it?.legs || [];
  let leg = null;
  const add = (coords, style) => {
    const c = (coords || []).filter(okLL);
    if (c.length < 2) return;
    overlays.push({ id: `trip-${overlays.length}`, fc: lineFC(c), style: { ...style, top: true } });
    legOf.push(legs.indexOf(leg));
    for (const [lng, lat] of c) points.push({ lat, lng });
  };
  for (leg of legs) {
    const a = leg.kind === 'bus' ? leg.board : leg.from;
    const b = leg.kind === 'bus' ? leg.alight : leg.to;
    for (const p of [a, b]) if (okPt(p)) points.push({ lat: p.lat, lng: p.lng });
    if (leg.kind === 'walk') {
      if (!okPt(a) || !okPt(b)) continue;
      const m = Number.isFinite(leg.meters) ? leg.meters : metersApprox(a, b);
      if (m < MIN_WALK_M) continue;
      add(leg.geometry?.length >= 2 ? leg.geometry : [toLL(a), toLL(b)], { kind: 'walk' });
    } else if (leg.kind === 'bus') {
      const color = appColor ? null : lineByCode?.get(String(leg.lineCode))?.color;
      for (const p of [leg.board, leg.alight]) if (p?.code != null) stops.add(String(p.code));
      const style = { kind: 'ride', ...(color ? { color } : {}) };
      const route = routeByCode?.get(String(leg.routeCode));
      if (leg.orderEstimated || !route || !stopByCode) { // a stop order we are not sure of: one straight segment
        if (okPt(a) && okPt(b)) add([toLL(a), toLL(b)], leg.orderEstimated ? { ...style, estimated: true } : style);
      } else {
        add(rideGeometry(route, stopByCode, shapes?.[String(leg.routeCode)], leg.boardIndex, leg.alightIndex), style);
        for (const c of route.stops.slice(leg.boardIndex + 1, leg.alightIndex)) {
          const st = stopByCode.get(String(c));
          if (okPt(st)) passing.push(toLL(st));
        }
      }
      if (okPt(leg.board)) markers.push({ ...leg.board, kind: 'board', label: leg.board.displayName });
      if (okPt(leg.alight)) markers.push({ ...leg.alight, kind: 'alight', label: leg.alight.displayName });
    }
  }
  // a transfer at the same stop: one marker there, the board one
  const same = (m, n) => (m.code != null && m.code === n.code) || (m.lat === n.lat && m.lng === n.lng);
  const kept = markers.filter((m) => m.kind !== 'alight' || !markers.some((n) => n.kind === 'board' && same(m, n)));
  if (passing.length) overlays.push({ id: 'trip-stops', fc: { type: 'FeatureCollection', features: passing.map((c) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: c } })) }, style: { kind: 'stops', top: true } });
  return { overlays, markers: kept, points, stops, legOf };
}

// ---------------------------------------------------------------- drawing

// The loaded shapes of the active city. loadShapes() caches per city and returns the same promise for a city, so that
// promise tells which city this synchronous copy (for the first paint) belongs to.
const sh = { base: null, now: null };
const shapes = () => {
  const base = loadShapes();
  if (sh.base !== base) { sh.base = base; sh.now = null; }
  return base.catch(() => ({})).then((s) => { if (sh.base === base) sh.now = s || {}; return s || {}; });
};
const shapesNow = () => (sh.base === loadShapes() ? sh.now : null);
let drawn = []; // overlay ids on the map now
let last = null; // what paint() drew, for fadeDone()
let gen = 0; // bumped by every draw and clear: a late shapes.json redraws only the trip it was asked for

function paint(map, it, data) {
  const f = tripFeatures(it, { ...data, shapes: shapesNow() });
  map.setFocus?.(f.stops);
  const ids = f.overlays.map((o) => o.id);
  for (const id of drawn) if (!ids.includes(id)) map.clearOverlay(id);
  for (const o of f.overlays) map.setOverlay(o.id, o.fc, o.style);
  drawn = ids;
  last = { overlays: f.overlays, legOf: f.legOf };
  drawIn(map, f.overlays);
  map.setMarkers('trip', f.markers);
  return f;
}

// ---------------------------------------------------------------- draw-in (Kostas, TEL-178)
// The trip draws itself from the destination back to you in 1.5 s, so you see where it ends first. Each frame only
// changes the lines' data. The stops' rings come in at the end. No motion when the phone asks for less.
const DRAW_MS = 1500;
let anim = 0;
const seg = (a, b) => Math.hypot((a[0] - b[0]) * KM_LNG(a[1]), a[1] - b[1]);
// the last `len` of a line (the part nearest its end), cut at the right point
function tail(coords, len) {
  const out = [coords[coords.length - 1]];
  let left = len;
  for (let i = coords.length - 1; i > 0 && left > 0; i--) {
    const d = seg(coords[i], coords[i - 1]);
    if (d <= left) { out.unshift(coords[i - 1]); left -= d; continue; }
    const t = left / d;
    out.unshift([coords[i][0] + (coords[i - 1][0] - coords[i][0]) * t, coords[i][1] + (coords[i - 1][1] - coords[i][1]) * t]);
    left = 0;
  }
  return out;
}
export const partialFC = (coords, len) => lineFC(len > 0 ? tail(coords, len) : [coords[coords.length - 1], coords[coords.length - 1]]);
function drawIn(map, overlays) {
  const me = ++anim;
  const raf = globalThis.requestAnimationFrame;
  const reduce = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
  if (!raf || reduce || !map.setOverlayData) return;
  const lines = overlays.filter((o) => o.style.kind !== 'stops').map((o) => {
    const c = o.fc.features[0].geometry.coordinates;
    let L = 0;
    for (let i = 1; i < c.length; i++) L += seg(c[i - 1], c[i]);
    return { id: o.id, c, L, fc: o.fc };
  });
  const rings = overlays.find((o) => o.style.kind === 'stops');
  const total = lines.reduce((n, l) => n + l.L, 0);
  if (!total) return;
  const empty = { type: 'FeatureCollection', features: [] };
  if (rings) map.setOverlayData(rings.id, empty);
  const t0 = performance.now();
  const ease = (x) => 1 - (1 - x) ** 3; // fast start, soft landing
  const frame = (now) => {
    if (me !== anim) return;
    const p = Math.min(1, (now - t0) / DRAW_MS);
    let shown = ease(p) * total; // from the end: the last leg first
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i];
      const take = Math.min(l.L, shown);
      shown -= take;
      map.setOverlayData(l.id, take >= l.L ? l.fc : partialFC(l.c, take));
    }
    if (p < 1) raf(frame);
    else if (rings) map.setOverlayData(rings.id, rings.fc);
  };
  frame(t0);
  raf(frame);
}

// Draws the trip at once (stop to stop until shapes.json is in), then again with the shapes. Returns the points to fit.
export function drawTrip(map, it, data) {
  const mine = ++gen;
  const f = paint(map, it, data);
  if (!shapesNow()) shapes().then(() => { if (gen === mine) paint(map, it, data); }).catch(() => {});
  return { points: f.points };
}

// Step by step: what you have done of the trip fades, up to `p` on leg `legIndex` (js/guide.js). A point off the line
// moves nothing. done and left are drawn as two overlays, so the line never has a gap.
export const splitAt = (coords, p, maxM = 80) => {
  const c = closestOnPath(coords, p);
  if (!c || c.meters > maxM) return null;
  const at = [c.point.lng, c.point.lat];
  return { done: [...coords.slice(0, c.index + 1), at], left: [at, ...coords.slice(c.index + 1)] };
};
export function fadeDone(map, legIndex, p) {
  if (!last || !map.setOverlayData) return;
  const done = [];
  let moved = false;
  last.overlays.forEach((o, i) => {
    const leg = last.legOf[i];
    if (leg == null || leg > legIndex) return;
    const c = o.fc.features[0].geometry.coordinates;
    if (leg < legIndex) { done.push(c); o.left = []; moved = true; return; }
    const s = p && splitAt(c, p);
    if (s) { done.push(s.done); o.left = s.left; moved = true; } else if (o.left) done.push(o.done || []);
    if (s) o.done = s.done;
  });
  if (!moved) return;
  anim++; // the draw-in must not paint over it
  const fc = { type: 'FeatureCollection', features: done.filter((c) => c.length > 1).map((c) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } })) };
  if (drawn.includes('trip-past')) map.setOverlayData('trip-past', fc);
  else { map.setOverlay('trip-past', fc, { kind: 'past', top: true }); drawn.push('trip-past'); }
  last.overlays.forEach((o, i) => {
    if (o.left && last.legOf[i] != null) map.setOverlayData(o.id, o.left.length > 1 ? lineFC(o.left) : { type: 'FeatureCollection', features: [] });
  });
}

export function clearTrip(map) {
  last = null;
  gen++;
  anim++;
  for (const id of drawn) map.clearOverlay(id);
  drawn = [];
  map.clearMarkers('trip');
  map.setFocus?.(null);
}
