// Stops on the map (TEL-360): a rounded bus icon at every zoom, a direction arrow up close, and a bounce when tapped.
// Zoom: below 15 small and thinned out (the stops with the most lines stay), 15 to 16.4 bigger, 16.5 and up every stop
// with its arrow and name. The arrow comes from data we already ship (routes + shapes): no request to citybus.

export const STOP_LAYERS = ['stops-icon', 'stops-icon-all'];
const ARROW_LAYER = 'stops-arrow';
const LABEL_LAYER = 'stops-label';
export const FULL_ZOOM = 16.5;

const COLORS = {
  light: { fill: '#17566a', bus: '#fff6e3', edge: null },
  dark: { fill: '#2b73cc', bus: '#fff6e3', edge: '#f2e4c4' },
};
const colorsFor = (theme) => COLORS[theme === 'dark' ? 'dark' : 'light'];

// ---------- direction (pure) ----------
const DEG = Math.PI / 180;
const NEAR_M = 35; // a stop further than this from its route's road is not on it
const CHORD_M = 18; // the road's direction is measured this far before and after the stop
const AGREE_DEG = 30;
const AGREE_SHARE = 0.7; // near a junction the routes disagree: no arrow, the plain icon
// TEL-441: a route's reading of a stop is left out when it is not reliable (the card hides, it does not correct):
const UTURN_DEG = 120; // the road turns back on the stop
const RIGHT_M = 4; // the road passes the stop twice, another way: kept only with the stop at least this far on its right
// TEL-463: a stop still without an arrow takes the opposite of the stop across the road (same or similar name), when:
const OPP_M = 50; // that stop is this close,
const OPP_SIDE_M = 2; // on its left (it is on the right of its own road) by at least this,
const OPP_ALONG_M = 30; // across the road, not further along it,
// and a route's road passes our stop going that way (± AGREE_DEG). Only arrows from the routes are used: no chain.

const angleBetween = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const bearingOf = (dx, dy) => (Math.atan2(dx, dy) / DEG + 360) % 360;
const toXY = (p, o) => [(p[0] - o.lng) * 111320 * Math.cos(o.lat * DEG), (p[1] - o.lat) * 110540];

function pointAlong(shape, cum, m) {
  const at = Math.max(0, Math.min(cum[cum.length - 1], m));
  let i = 0;
  while (i < cum.length - 2 && cum[i + 1] < at) i++;
  const k = (at - cum[i]) / (cum[i + 1] - cum[i] || 1);
  return [shape[i][0] + (shape[i + 1][0] - shape[i][0]) * k, shape[i][1] + (shape[i + 1][1] - shape[i][1]) * k];
}

// Walks the route's stops in order along its road, so a road that passes a stop twice is read the right way.
// Left out (TEL-441): the first and last stop (terminus), a stop where the road turns back (U-turn), and a stop the
// road passes again going another way, unless the stop is on the right of the pass read (we drive on the right).
function routeBearings(route, shape, stopByCode, add, road) {
  const first = stopByCode.get(route.stops[0]);
  if (!first || shape.length < 2) return;
  const cum = [0];
  for (let i = 1; i < shape.length; i++) {
    const a = toXY(shape[i - 1], first);
    const b = toXY(shape[i], first);
    cum.push(cum[i - 1] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  const last = route.stops.length - 1;
  let from = 0;
  route.stops.forEach((code, n) => {
    const s = stopByCode.get(code);
    if (!s) return;
    let best = null;
    let done = false;
    const near = []; // every place the road comes within NEAR_M of the stop: where along it, which way
    for (let i = 0; i < shape.length - 1; i++) {
      const a = toXY(shape[i], s);
      const b = toXY(shape[i + 1], s);
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const len2 = dx * dx + dy * dy;
      if (!len2) continue;
      const k = Math.max(0, Math.min(1, -(a[0] * dx + a[1] * dy) / len2));
      const d = Math.hypot(a[0] + k * dx, a[1] + k * dy);
      const m = cum[i] + k * Math.sqrt(len2);
      if (d <= NEAR_M) near.push({ m, deg: bearingOf(dx, dy) });
      if (i < from || done) continue;
      if (d <= NEAR_M && (!best || d < best.d - 0.5)) best = { d, i, m };
      else if (best && cum[i] - best.m > 150) done = true;
    }
    for (const h of near) road(code, h.deg);
    if (!best) return;
    from = best.i;
    if (n === 0 || n === last) return; // terminus
    const p = toXY(pointAlong(shape, cum, best.m - CHORD_M), s);
    const c = toXY(pointAlong(shape, cum, best.m), s);
    const q = toXY(pointAlong(shape, cum, best.m + CHORD_M), s);
    const chord = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (chord < 8) return;
    const deg = bearingOf(q[0] - p[0], q[1] - p[1]);
    if (Math.hypot(c[0] - p[0], c[1] - p[1]) > 3 && Math.hypot(q[0] - c[0], q[1] - c[1]) > 3
      && angleBetween(bearingOf(c[0] - p[0], c[1] - p[1]), bearingOf(q[0] - c[0], q[1] - c[1])) > UTURN_DEG) return; // U-turn
    const twice = near.some((h) => Math.abs(h.m - best.m) > 2 * CHORD_M && angleBetween(h.deg, deg) > AGREE_DEG);
    if (twice) {
      const right = ((q[1] - p[1]) * -p[0] - (q[0] - p[0]) * -p[1]) / chord; // the stop (0, 0) right of p→q, in m
      if (right < RIGHT_M) return;
    }
    add(code, deg);
  });
}

// Stop names compared for the stop across the road: no accents, no «ΠΡΟΣ …» ending, only letters and digits.
const plainName = (x) => String(x || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
  .replace(/\s*(-\s*)?(ΠΡΟΣ|ΠΡ\.)\s+.*$/, '').replace(/[^A-ZΑ-Ω0-9]+/g, ' ').trim();
function similarName(a, b) {
  if (!a || !b) return false;
  if (a === b || a.startsWith(b) || b.startsWith(a)) return true;
  const x = new Set(a.split(' '));
  const y = new Set(b.split(' '));
  const shared = [...x].filter((w) => w.length > 2 && y.has(w)).length;
  return shared / Math.min(x.size, y.size) >= 0.6;
}

// TEL-463: the stop across the road whose arrow ours is the opposite of, or null. `arrows` holds the routes' arrows only.
function oppositeOf(s, arrows, stopByCode, roadDirs, names) {
  const name = names(s);
  let best = null;
  for (const [code, deg] of arrows) {
    const o = stopByCode.get(code);
    if (!o || Math.abs(o.lat - s.lat) > 0.0006 || Math.abs(o.lng - s.lng) > 0.0008) continue; // ~65 m: far, skip early
    const v = toXY([s.lng, s.lat], o); // our stop, seen from o
    const d = Math.hypot(v[0], v[1]);
    if (d > OPP_M) continue;
    const ux = Math.sin(deg * DEG);
    const uy = Math.cos(deg * DEG);
    if (ux * v[1] - uy * v[0] < OPP_SIDE_M || Math.abs(ux * v[0] + uy * v[1]) > OPP_ALONG_M) continue; // left of o, across
    const want = (deg + 180) % 360;
    if (!roadDirs.some((r) => angleBetween(r, want) <= AGREE_DEG) || !similarName(name, names(o))) continue;
    if (!best || d < best.d) best = { d, deg: want };
  }
  return best;
}

// Map(stop code -> degrees from north). A stop is left out when its direction is unclear.
export function stopBearings(data, shapes) {
  const seen = new Map();
  const roads = new Map(); // stop code -> the directions of every route's road near it
  const add = (code, b) => (seen.get(code) || seen.set(code, []).get(code)).push(b);
  const road = (code, b) => (roads.get(code) || roads.set(code, []).get(code)).push(b);
  for (const r of data.routes) {
    if (r.confidence >= 0.5 && shapes?.[r.code]) routeBearings(r, shapes[r.code], data.stopByCode, add, road);
  }
  const out = new Map();
  for (const [code, list] of seen) {
    let group = [];
    for (const b of list) {
      const g = list.filter((v) => angleBetween(v, b) <= AGREE_DEG);
      if (g.length > group.length) group = g;
    }
    if (group.length / list.length < AGREE_SHARE) continue;
    const x = group.reduce((v, b) => v + Math.sin(b * DEG), 0);
    const y = group.reduce((v, b) => v + Math.cos(b * DEG), 0);
    out.set(code, Math.round(bearingOf(x, y)) % 360);
  }
  const fromRoutes = new Map(out);
  const cache = new Map();
  const names = (st) => cache.get(st.code) ?? cache.set(st.code, plainName(st.name)).get(st.code);
  for (const [code, dirs] of roads) {
    const s = data.stopByCode.get(code);
    if (out.has(code) || !s) continue;
    const o = oppositeOf(s, fromRoutes, data.stopByCode, dirs, names);
    if (o) out.set(code, Math.round(o.deg) % 360);
  }
  return out;
}

// ---------- drawing ----------
function drawStop(x, size, c, simple) {
  const u = size / 32;
  x.save();
  x.scale(u, u);
  x.beginPath();
  x.roundRect(2, 2, 28, 28, 8);
  x.fillStyle = c.fill;
  x.fill();
  if (c.edge) { x.lineWidth = 1.6; x.strokeStyle = c.edge; x.stroke(); }
  x.fillStyle = c.bus;
  x.beginPath();
  x.roundRect(8.5, 7.5, 15, 15.5, 3);
  x.fill();
  x.fillRect(10, 23, 3, 2);
  x.fillRect(19, 23, 3, 2);
  x.fillStyle = c.fill;
  x.fillRect(10.5, 10, 11, simple ? 6 : 5.5);
  if (!simple) {
    x.beginPath();
    x.arc(12.5, 19.5, 1.3, 0, Math.PI * 2);
    x.arc(19.5, 19.5, 1.3, 0, Math.PI * 2);
    x.fill();
  }
  x.restore();
}

function stopCanvas(theme, simple, px = 64) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = px;
  drawStop(canvas.getContext('2d'), px, colorsFor(theme), simple);
  return canvas;
}

function arrowCanvas(theme) {
  const c = colorsFor(theme);
  const canvas = document.createElement('canvas');
  canvas.width = 28;
  canvas.height = 20;
  const x = canvas.getContext('2d');
  x.beginPath();
  x.moveTo(14, 2);
  x.lineTo(26, 18);
  x.lineTo(2, 18);
  x.closePath();
  x.lineJoin = 'round';
  x.lineWidth = 3;
  x.strokeStyle = c.bus;
  x.stroke();
  x.fillStyle = c.fill;
  x.fill();
  return canvas;
}

// The stop drawn big on a picture of the map (the hold menu): icon above the spot, tip, dot and direction arrow.
export function drawStopPin(x, px, py, theme, arrowDeg = null) {
  const c = colorsFor(theme);
  const size = 54;
  const tip = 12;
  x.save();
  x.translate(px, py);
  x.fillStyle = c.fill;
  x.beginPath();
  x.moveTo(-8, -tip - 3);
  x.lineTo(8, -tip - 3);
  x.lineTo(0, -3);
  x.closePath();
  x.fill();
  x.save();
  x.translate(-size / 2, -tip - size);
  drawStop(x, size, c, false);
  x.restore();
  x.beginPath();
  x.arc(0, 0, 5.5, 0, Math.PI * 2);
  x.fillStyle = c.fill;
  x.fill();
  x.lineWidth = 2.5;
  x.strokeStyle = c.bus;
  x.stroke();
  if (arrowDeg != null) {
    x.rotate(arrowDeg * DEG);
    x.drawImage(arrowCanvas(theme), -7, -19, 14, 10);
  }
  x.restore();
}

function putImage(map, name, canvas) {
  if (map.hasImage(name)) map.removeImage(name);
  map.addImage(name, canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height), { pixelRatio: 2 });
}

const SIZE_STOPS = [11, 0.42, 14.9, 0.54, 15, 0.68, 16.4, 0.78, FULL_ZOOM, 0.94, 19, 1.08];
const ICON_SIZE = ['interpolate', ['linear'], ['zoom'], ...SIZE_STOPS];

// The icon's size in CSS px at a zoom, the same curve as the map layers (for the tapped stop).
export function stopIconPx(zoom) {
  const s = SIZE_STOPS;
  if (zoom <= s[0]) return s[1] * 32;
  for (let i = 2; i < s.length; i += 2) {
    if (zoom <= s[i]) return (s[i - 1] + ((zoom - s[i - 2]) / (s[i] - s[i - 2])) * (s[i + 1] - s[i - 1])) * 32;
  }
  return s[s.length - 1] * 32;
}

const notSelected = (code) => ['!=', ['get', 'code'], code ?? ''];

// Call on every style load: a new style starts with no images. Added last, so stops sit above place names.
export function addStopLayers(map, fc, theme, selected, text) {
  putImage(map, 'tel-stop', stopCanvas(theme, false));
  putImage(map, 'tel-stop-small', stopCanvas(theme, true));
  putImage(map, 'tel-stop-arrow', arrowCanvas(theme));
  map.addSource('stops', { type: 'geojson', data: fc });
  const filter = notSelected(selected);
  const image = ['step', ['zoom'], 'tel-stop-small', 15, 'tel-stop'];
  map.addLayer({
    id: 'stops-icon', type: 'symbol', source: 'stops', minzoom: 11, maxzoom: FULL_ZOOM, filter,
    layout: { 'icon-image': image, 'icon-size': ICON_SIZE, 'icon-padding': 1, 'symbol-sort-key': ['-', 0, ['get', 'lines']] },
  });
  map.addLayer({
    id: 'stops-icon-all', type: 'symbol', source: 'stops', minzoom: FULL_ZOOM, filter,
    layout: { 'icon-image': 'tel-stop', 'icon-size': ICON_SIZE, 'icon-allow-overlap': true },
  });
  map.addLayer({
    id: LABEL_LAYER, type: 'symbol', source: 'stops', minzoom: FULL_ZOOM, filter, // the tapped stop's name is on the sheet
    layout: {
      'text-field': ['get', 'name'], 'text-font': text.font, 'text-size': 12, 'text-anchor': 'top',
      'text-offset': [0, 1.5], 'text-max-width': 9, 'text-optional': true,
    },
    paint: { 'text-color': text.color, 'text-halo-color': text.halo, 'text-halo-width': 1.6 },
  });
  map.addLayer({
    id: ARROW_LAYER, type: 'symbol', source: 'stops', minzoom: FULL_ZOOM,
    filter: ['all', ['has', 'bearing'], filter],
    layout: {
      'icon-image': 'tel-stop-arrow', 'icon-size': ICON_SIZE, 'icon-offset': [0, -24], 'icon-rotate': ['get', 'bearing'],
      'icon-rotation-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true,
    },
  });
}

export function setSelectedStopFilter(map, code) {
  const filter = notSelected(code);
  for (const id of [...STOP_LAYERS, LABEL_LAYER]) if (map.getLayer(id)) map.setFilter(id, filter);
  if (map.getLayer(ARROW_LAYER)) map.setFilter(ARROW_LAYER, ['all', ['has', 'bearing'], filter]);
}

// ---------- the tapped stop: a big icon rises from the stop with a bounce (like Apple Maps) ----------
// The dot and the arrow stay on the real spot; the icon stands above it, so the stop across the road stays visible.
const PIN = 64;
const STEM = 9;
const LIFT = STEM + 3;

export function createSelectedStop(map, reduced) {
  const root = document.createElement('div');
  Object.assign(root.style, { width: '0', height: '0', pointerEvents: 'none' });
  const lift = document.createElement('div');
  Object.assign(lift.style, {
    position: 'absolute', left: `${-PIN / 2}px`, bottom: `${LIFT}px`, width: `${PIN}px`, height: `${PIN}px`,
    transformOrigin: `50% calc(100% + ${LIFT}px)`,
  });
  const stem = document.createElement('div');
  Object.assign(stem.style, {
    position: 'absolute', left: '50%', top: 'calc(100% - 2px)', marginLeft: '-8px', width: '0', height: '0',
    borderLeft: '8px solid transparent', borderRight: '8px solid transparent', borderTop: `${STEM + 2}px solid`,
  });
  const dot = document.createElement('div');
  Object.assign(dot.style, { position: 'absolute', left: '-6px', top: '-6px', width: '12px', height: '12px', borderRadius: '50%', boxSizing: 'border-box', borderWidth: '2.5px', borderStyle: 'solid' });
  const arrow = document.createElement('canvas');
  Object.assign(arrow.style, { position: 'absolute', left: '-7px', top: '-5px', width: '14px', height: '10px' });
  root.append(dot, arrow, lift);
  root.setAttribute('aria-hidden', 'true'); // a drawing: the stop's name is the card's title
  const marker = new maplibregl.Marker({ element: root, anchor: 'center' });
  let current = null;
  let on = false;
  let closing = null;

  function sync() {
    if (!current) return;
    const showArrow = current.bearing != null && map.getZoom() >= FULL_ZOOM;
    arrow.style.display = showArrow ? '' : 'none';
    if (showArrow) arrow.style.transform = `rotate(${current.bearing - map.getBearing()}deg) translateY(-14px)`;
  }
  map.on('zoom', sync);
  map.on('rotate', sync);

  return {
    show(stop, theme, still = false) { // still: no bounce (the boot logo lands on it, TEL-365)
      const same = on && current?.code === stop.code;
      closing?.cancel();
      closing = null;
      current = stop;
      const c = colorsFor(theme);
      const icon = stopCanvas(theme, false, PIN * 3);
      Object.assign(icon.style, { position: 'absolute', inset: '0', width: '100%', height: '100%' });
      stem.style.borderTopColor = c.fill;
      dot.style.background = c.fill;
      dot.style.borderColor = c.bus;
      const a = arrowCanvas(theme);
      arrow.width = a.width;
      arrow.height = a.height;
      arrow.getContext('2d').drawImage(a, 0, 0);
      lift.replaceChildren(stem, icon);
      marker.setLngLat([stop.lng, stop.lat]);
      if (!on) { marker.addTo(map); root.removeAttribute('aria-label'); on = true; } // addTo() stamps «Map marker»
      sync();
      if (!same && !still && !reduced()) {
        lift.animate([
          { transform: 'scale(.22) rotate(0deg)' },
          { transform: 'scale(1.12) rotate(-7deg)', offset: 0.36 },
          { transform: 'scale(.97) rotate(4deg)', offset: 0.6 },
          { transform: 'scale(1.01) rotate(-1.5deg)', offset: 0.82 },
          { transform: 'scale(1) rotate(0deg)' },
        ], { duration: 640, easing: 'ease-out' });
      }
    },
    hide() {
      if (!on) return;
      current = null;
      on = false;
      if (reduced()) { marker.remove(); return; }
      closing = lift.animate([{ transform: 'scale(1)' }, { transform: 'scale(.22)', opacity: 0 }], { duration: 200, easing: 'ease-in', fill: 'forwards' });
      closing.onfinish = () => { closing?.cancel(); closing = null; if (!on) marker.remove(); };
    },
    // Is this screen point on the big icon or on the spot under it?
    hit(point) {
      if (!on || !current) return false;
      const p = map.project([current.lng, current.lat]);
      const dx = Math.abs(point.x - p.x);
      const dy = point.y - p.y;
      return dx <= PIN / 2 + 4 && dy >= -(PIN + LIFT + 4) && dy <= 14;
    },
    code: () => (on ? current?.code ?? null : null),
    // The big icon on screen: its centre and the size of the drawn square (28 of the canvas's 32 units).
    rect() {
      if (!on) return null;
      const r = lift.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, size: (r.width * 28) / 32 };
    },
  };
}
