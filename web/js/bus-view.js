// Bus view (#/bus/{vehicleCode}?route={routeCode}&stop={stopCode}): the route of ONE bus as a stop timeline.
// Live data exists only per stop, so the bus is followed through the stop it was opened from (the "anchor"): its live
// ETA there is the only measured time; everything else is that ETA plus/minus the route's typical leg times (an
// ESTIMATE, labelled so). Route order itself is inferred (routes.json), see route.confidence. Styles: css/extras.css (bv-).
import { h, icon, lineBadge, fmtClock, fitCardName } from './ui.js';
import { createLivePoller, DEMO, STALE_MS } from './api.js';
import { loadShapes } from './data.js';
import { closestOnPath } from './geo.js';
import { t, tn, N_, APP_NAME, ageWords, etaWords, etaTxt } from './i18n.js';
import { cityHash } from './route.js';

export const MAX_SNAP_M = 250; // a GPS fix farther than this from the stop polyline is not trusted for placement
const TICK_MS = 5000;
const NOW_SEC = 15;
const LOW_CONF = 0.5;

// ---------------------------------------------------------------- pure maths

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));

// Where a GPS point sits along the stop polyline: { seg, t, meters } = between stop `seg` and `seg + 1`, fraction t.
// null when there is no route, no usable point, or the point is farther than MAX_SNAP_M from the route.
export function locateOnRoute(pts, p) {
  if (!Array.isArray(pts) || pts.length < 2 || !p || !Number.isFinite(p.lat) || !Number.isFinite(p.lng)) return null;
  const c = closestOnPath(pts.map((s) => [s.lng, s.lat]), p);
  if (!c || c.meters > MAX_SNAP_M) return null;
  return { seg: c.index, t: c.t, meters: c.meters };
}

// Pure timeline of one bus along `route` ({ stops: string[], legSec: number[], confidence? }).
// anchorStop/anchorEtaSec/fetchedAt: its live ETA at that stop as of fetchedAt. vehiclePos: locateOnRoute() result or null.
// Returns null if the anchor is not on the route. Otherwise:
//   rows[i] = { index, code, state: 'passed'|'upcoming', kind: 'past'|'anchor'|'estimate', at: epoch ms|null, etaSec: number|null }
//   seg = the bus is between stop `seg` and `seg + 1` (-1 = before the first stop); next = seg + 1 (first upcoming stop)
// Only the anchor row is measured (kind 'anchor'); stops before it use the leg times backwards (or, with a consistent
// GPS placement, the remaining time scaled over the legs ahead of the bus), stops after it the legs forwards.
export function busTimeline(route, anchorStop, anchorEtaSec, fetchedAt, vehiclePos, now = Date.now()) {
  const stops = route && Array.isArray(route.stops) ? route.stops.map(String) : [];
  const n = stops.length;
  if (n < 1) return null;
  const leg = (i) => { const v = Number(route.legSec && route.legSec[i]); return Number.isFinite(v) && v > 0 ? v : 60; };
  const cum = (from, to) => { let s = 0; for (let i = from; i < to; i++) s += leg(i); return s; }; // typical bus seconds, stop `from` -> `to`

  const code = String(anchorStop);
  const cands = [];
  stops.forEach((c, i) => { if (c === code) cands.push(i); });
  if (!cands.length) return null;
  const hasPos = !!vehiclePos && Number.isFinite(vehiclePos.seg) && vehiclePos.seg >= 0;
  // a stop that appears twice (loop): the first occurrence ahead of the bus, else the last one
  const a = hasPos ? (cands.find((i) => i > vehiclePos.seg) ?? cands[cands.length - 1]) : cands[cands.length - 1];

  const etaIn = Number.isFinite(Number(anchorEtaSec)) ? Number(anchorEtaSec) : 0;
  const anchorAt = Math.max(now, fetchedAt + etaIn * 1000);
  const R = (anchorAt - now) / 1000; // seconds until the bus reaches the anchor

  let seg = -1;
  let t = 0;
  let usedPosition = false;
  let k = 1; // remaining-time scale over the legs between the bus and the anchor
  if (hasPos && vehiclePos.seg < a) {
    const tt = clamp(Number(vehiclePos.t) || 0, 0, 1);
    const T = (1 - tt) * leg(vehiclePos.seg) + cum(vehiclePos.seg + 1, a);
    // GPS says the bus is far behind while the ETA says it is about to arrive: the placement is wrong (loop / hairpin), ignore it
    if (!(T > 2.5 * R + 180) && T > 0) { seg = vehiclePos.seg; t = tt; usedPosition = true; k = clamp(R / T, 0.4, 3); }
  }
  if (!usedPosition) {
    for (let j = a - 1; j >= 0; j--) {
      if (anchorAt - cum(j, a) * 1000 <= now) {
        seg = j;
        const at0 = anchorAt - cum(j, a) * 1000, at1 = anchorAt - cum(j + 1, a) * 1000;
        t = at1 > at0 ? clamp((now - at0) / (at1 - at0), 0, 1) : 0;
        break;
      }
    }
  }

  const rows = [];
  for (let i = 0; i < n; i++) {
    let state = 'upcoming', kind = 'estimate', at = null;
    if (i <= seg) { state = 'passed'; kind = 'past'; }
    else if (i === a) { kind = 'anchor'; at = anchorAt; }
    else if (i < a) at = usedPosition ? Math.min(anchorAt, now + 1000 * k * ((1 - t) * leg(seg) + cum(seg + 1, i))) : anchorAt - cum(i, a) * 1000;
    else at = anchorAt + cum(a, i) * 1000;
    rows.push({ index: i, code: stops[i], state, kind, at, etaSec: at == null ? null : Math.max(0, Math.round((at - now) / 1000)) });
  }
  return {
    anchor: a, seg, t, usedPosition, rows, next: seg + 1, remainingSec: Math.round(R),
    endAt: rows[n - 1].at, lowConfidence: Number(route.confidence) < LOW_CONF,
  };
}

// The three rows of the folded list are the bus, this stop and the terminus: the stop the bus was opened from while the bus is on its way there (mine), else the next
// stop.
export function busGlance(tl, myStop) {
  const at = tl.rows[tl.anchor];
  const isMine = (r) => r.code === String(myStop) && r.state === 'upcoming';
  const mine = myStop == null ? null : isMine(at) ? at : tl.rows.find(isMine) || null;
  const row = mine || tl.rows[tl.next] || at;
  return { row, mine: !!mine };
}

// "τώρα" / "σε 9 λεπτά" / "σε 1 ώρα και 5 λεπτά" (TEL-254)
export const inText = (sec) => (sec < NOW_SEC ? t('τώρα') : t('σε {when}', { when: etaWords(sec) }));

// ---------------------------------------------------------------- view

const shapes = () => loadShapes().catch(() => ({})); // loadShapes caches per city
const validShape = (c) => (Array.isArray(c) && c.length > 1 ? c : null);
const routeFc = (coordinates, routeCode) => ({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: { routeCode }, geometry: { type: 'LineString', coordinates } }] });
const LIVE_FLAG = () => h('span', { class: 'ex-chip ex-chip-live' }, h('span', { class: 'ex-chip-dot', 'aria-hidden': 'true' }), 'LIVE');

const ERR_TEXT = {
  network: N_('Δεν υπάρχει σύνδεση με το διαδίκτυο.'),
  timeout: N_('Η απάντηση άργησε πολύ.'),
  upstream: N_('Η υπηρεσία πληροφόρησης δεν ανταποκρίνεται αυτή τη στιγμή.'),
  bad: N_('Η απάντηση του διακομιστή δεν ήταν έγκυρη.'),
};

export function mountBus(container, ctx, { vehicleCode, route: routeParam, stop: stopParam } = {}) {
  vehicleCode = String(vehicleCode ?? '');
  const data = ctx.data;
  let dead = false;
  let route = routeParam ? data.routeByCode.get(String(routeParam)) || null : null;
  let anchorCode = stopParam && data.stopByCode.has(String(stopParam)) ? String(stopParam) : null;
  const origin = anchorCode; // where "close" goes back to

  let found = null; // last sighting: { v, fetchedAt, stop, pos }
  let gone = false;
  let misses = 0; // consecutive "advance the anchor" steps without seeing the bus
  let st = { data: null, error: null, loading: true, nextAt: 0 };
  let lastFetched = 0;
  let poller = null;
  let rowEls = []; // { li, name, sub, clock, inn, tag, i }
  const open = [false, false]; // the stops before mine, the stops after it: folded until tapped (TEL-448)
  let moreOpen = false;
  let fitted = false;
  let markersKey = '';
  let tl = null;
  let timer = null;

  const line = () => (route && data.lineByCode.get(route.lineCode)) || (found && data.lineByCode.get(found.v.lineCode)) || null;

  // Map calls go through one queue so they wait for map.ready and run in order, even after destroy.
  let mapQ = Promise.resolve(ctx.map && ctx.map.ready).catch(() => {});
  const onMap = (fn) => { mapQ = mapQ.then(() => { try { if (ctx.map) fn(ctx.map); } catch (e) { console.warn('map', e); } }); };

  // ---- skeleton ----
  // header (TEL-249, the stop card's: UI-PROTOCOL U2–U5): ⓘ · the route's name, the line badge and LIVE under it · ✕.
  // The kit's .card-head and .g-circle (css/ui-kit.css); placed in css/extras.css (bv-head).
  const root = h('div', { class: 'ex-view bv sheet-inset' });
  const round = (name, label, onclick, attrs = {}) => h('button', { type: 'button', class: 'btn round g-circle', 'aria-label': label, title: label, onclick, ...attrs }, icon(name));
  const badgeBox = h('span', { class: 'bv-badge' });
  const title = h('h1', { class: 'bv-title card-title' }, t('Διαδρομή οχήματος'));
  const flagBox = h('span', { class: 'bv-flag' });
  const closeBtn = round('close', t('Κλείσιμο'), () => ctx.navigate(origin ? `#/stop/${encodeURIComponent(origin)}` : '#/'));
  // the notes on how the times are made, behind ⓘ
  const moreBtn = round('info', t('Πληροφορίες'), () => {
    moreOpen = !moreOpen; moreBtn.setAttribute('aria-expanded', String(moreOpen)); more.hidden = !moreOpen;
  }, { 'aria-expanded': 'false' });
  const head = h('header', { class: 'bv-head' },
    h('div', { class: 'bv-top card-head' },
      moreBtn,
      h('div', { class: 'bv-titles' }, title, h('div', { class: 'bv-peek' }, badgeBox, flagBox),
        h('span', { class: 'bv-peek-end', 'aria-hidden': 'true', 'data-peek-end': '' })), // low ends under it (js/sheet.js)
      closeBtn));
  const banner = h('div', { class: 'bv-banner', role: 'status', hidden: true });
  const caveat = h('p', { class: 'ex-note', role: 'note', hidden: true });
  const list = h('ol', { class: 'bv-list' });
  const foot = h('p', { class: 'ex-sub bv-foot' });
  const legend = h('p', { class: 'ex-sub bv-legend' });
  // secondary text lives behind the "⋯" button
  const more = h('div', { class: 'bv-more', hidden: true }, caveat, foot, legend,
    DEMO ? h('p', { class: 'ex-note' }, t('Δεδομένα προσομοίωσης (demo): δεν είναι πραγματικά λεωφορεία.')) : null);
  root.append(head, banner, list, more);
  container.replaceChildren(root);

  // The stops between two of the three rows, as one button: «9 στάσεις», opens in place.
  const folds = [0, 1].map((k) => {
    const label = h('span', {});
    const btn = h('button', { type: 'button', class: 'bv-foldbtn press', 'aria-expanded': 'false', onclick: () => { open[k] = !open[k]; paint(Date.now()); } },
      h('span', { class: 'bv-dot is-small', 'aria-hidden': 'true' }), label, icon('chevron-down'));
    return { li: h('li', { class: 'bv-fold', hidden: true }, btn), btn, label };
  });

  // ---- the name, as the stop's (js/arrivals-view.js, U4): one line at low and mid, 17 px, shrunk down to 14 px before
  // it is cut with "…"; at up its own row, 24 px (less if its longest word would not fit), up to two lines. Towards up
  // it grows as a transform (css/extras.css, by --u: U8); halfway up it moves to its own row in a short blur (U10).
  // Measured only at low and mid, with transitions off (U16), again when a font arrives (U17).
  const sheetEl = document.getElementById('sheet');
  function fitName() { if (!dead) fitCardName(title, head); } // js/ui.js (TEL-337)
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const setUp = (on) => {
    if (head.classList.contains('is-up') === on) return;
    head.classList.toggle('is-up', on);
    if (!on) fitName();
    if (!reduceMotion.matches) title.animate([{ filter: 'blur(3px)' }, { filter: 'blur(0)' }], { duration: 180, easing: 'ease-out' });
  };
  const upRow = () => !!sheetEl && (sheetEl.dataset.state === 'full' || sheetEl.classList.contains('dragging'))
    && (parseFloat(sheetEl.style.getPropertyValue('--sheet-t')) || 0) > 1.5; // halfway from mid to up
  // the observer watches only the state and a drag starting or ending; sheet.js says when --sheet-t crosses 1.5
  // (sheet:upper), so nothing runs on every frame of a drag (TEL-305)
  const tMO = new MutationObserver(() => setUp(upRow()));
  if (sheetEl) tMO.observe(sheetEl, { attributes: true, attributeFilter: ['class', 'data-state'] });
  const onUpper = () => setUp(upRow());
  const onLeaveUp = () => setUp(false);
  sheetEl?.addEventListener('sheet:upper', onUpper);
  sheetEl?.addEventListener('sheet:leave-full', onLeaveUp);
  document.fonts?.ready.then(fitName);
  document.fonts?.addEventListener('loadingdone', fitName);

  // ---- rows (rebuilt only when the route changes) ----
  function buildRows() {
    list.replaceChildren();
    rowEls = [];
    if (!route) return;
    const n = route.stops.length;
    route.stops.forEach((c, i) => {
      const s = data.stopByCode.get(c);
      const end = i === 0 ? t('Αφετηρία') : i === n - 1 ? t('Τέρμα') : '';
      const when = h('span', { class: 'bv-when tabular' });
      const sub = h('span', { class: 'ex-sub' });
      const dot = h('span', { class: 'bv-dot', 'aria-hidden': 'true' });
      const name = h('span', { class: 'bv-name' }, s ? s.displayName : t('Στάση {code}', { code: c }));
      const li = h('li', { class: 'bv-row', 'data-i': String(i) }, dot,
        h('a', { class: 'bv-link press', href: cityHash(`#/stop/${encodeURIComponent(c)}`) }, name, sub), when);
      rowEls.push({ li, dot, when, sub, i, plainSub: end ? `${end} · #${c}` : `#${c}`, ico: '' });
      list.append(li);
    });
    list.append(folds[0].li, folds[1].li);
  }

  // ---- header + header-ish bits ----
  function paintHead() {
    const l = line();
    root.style.setProperty('--lc', (l && l.color) || (found && found.v.color) || 'var(--primary)');
    root.style.setProperty('--lc-text', (l && l.textColor) || '#fff');
    badgeBox.replaceChildren(lineBadge(l || { code: found ? found.v.lineCode : route ? route.lineCode : '' }));
    const name = route ? route.displayName : found ? found.v.routeName : t('Διαδρομή οχήματος');
    if (title.textContent !== name) { title.textContent = name; title.title = name; fitName(); }
    document.title = `${name} · ${APP_NAME}`;
    flagBox.replaceChildren();
    if (found && !gone) flagBox.append(found.v.live ? LIVE_FLAG() : h('span', { class: 'ex-chip ex-chip-sched' }, icon('clock'), t('ΠΡΟΓΡ.')));
    else if (gone) flagBox.append(h('span', { class: 'ex-chip ex-chip-sched' }, t('Εκτός live')));
  }

  const nameOf = (c) => (data.stopByCode.get(c) || {}).displayName || t('Στάση {code}', { code: c });

  // ---- one paint: cheap, called after every poll and every TICK_MS ----
  function paint(now) {
    if (dead) return;
    paintHead();
    const n = route ? route.stops.length : 0;

    // banner: errors, stale data, vanished vehicle
    const age = st.data ? (now - st.data.fetchedAt) / 1000 : 0;
    const stale = !!st.data && now - st.data.fetchedAt > STALE_MS;
    const msgs = [];
    if (!anchorCode) msgs.push(t('Άνοιξε το όχημα από μια στάση (ή από τον χάρτη) για να δεις τη ζωντανή του θέση.'));
    else if (st.error && !st.data) msgs.push(`${t('Δεν φορτώθηκαν τα δεδομένα.')} ${t(ERR_TEXT[st.error.kind] || ERR_TEXT.upstream)}`);
    else if (gone) msgs.push(t('Το όχημα δεν εμφανίζεται πλέον στα live δεδομένα. Η διαδρομή παραμένει στον χάρτη.'));
    else if (stale) msgs.push(t('Παλιά δεδομένα: ενημερώθηκαν πριν {age}.', { age: ageWords(age) }) + (st.error ? ` ${ERR_TEXT[st.error.kind] ? t(ERR_TEXT[st.error.kind]) : ''}` : ''));
    else if (found && !found.v.live) msgs.push(t('Δεν υπάρχει ζωντανή θέση για αυτό το δρομολόγιο: οι ώρες βασίζονται στο πρόγραμμα της στάσης και μπορεί να μην τηρηθούν.'));
    banner.hidden = !msgs.length;
    banner.textContent = msgs.join(' ');
    banner.classList.toggle('is-bad', gone || !!(st.error && !st.data));

    // timeline
    tl = null;
    if (route && found && !gone) {
      tl = busTimeline(route, found.stop, found.v.etaSec, found.fetchedAt, found.pos, now);
    }
    const g = tl ? busGlance(tl, origin) : null;
    if (g && origin && !g.mine && banner.hidden) { banner.hidden = false; banner.textContent = t('Πέρασε από τη στάση «{name}».', { name: nameOf(origin) }); }
    caveat.hidden = !(route && Number(route.confidence) < LOW_CONF);
    caveat.textContent = t('Η σειρά των στάσεων αυτής της διαδρομής συμπεραίνεται και ίσως έχει λάθη (κυκλική ή με φουρκέτες)· οι ώρες είναι ενδεικτικές.');

    if (!route) {
      list.replaceChildren(h('li', { class: 'ex-empty' }, t('Δεν υπάρχει γνωστή σειρά στάσεων για αυτή τη διαδρομή.')));
    } else {
      list.classList.toggle('is-tl', !!g);
      list.classList.toggle('is-live', !!g && found.v.live);
      const mid = g ? g.row.index : -1; // my stop, or the next one
      // where the bus is now: the stop it left last. Before the first stop, the first stop itself.
      const busAt = !g ? -1 : tl.seg >= 0 ? tl.seg : mid > 0 ? 0 : -1;
      const setIco = (r, name) => { if (r.ico !== name) { r.ico = name; r.dot.replaceChildren(...(name ? [icon(name)] : [])); } };
      for (const r of rowEls) {
        const row = tl ? tl.rows[r.i] : null;
        r.li.removeAttribute('aria-current');
        if (!row) { // no live data: the plain list of the route's stops
          r.li.className = `bv-row${r.i === 0 || r.i === n - 1 ? ' is-key' : ''}${r.i === n - 1 ? ' is-end' : ''}`;
          r.li.hidden = false; setIco(r, ''); r.when.textContent = ''; r.sub.textContent = r.plainSub;
          continue;
        }
        const role = r.i === mid ? 'mid' : r.i === busAt ? 'bus' : r.i === n - 1 ? 'end' : '';
        r.li.className = `bv-row${role ? ` is-key is-${role}` : ''}${r.i === n - 1 ? ' is-end' : ''}`;
        r.li.hidden = !role && (r.i < busAt || r.i <= tl.seg || !open[r.i < mid ? 0 : 1]);
        setIco(r, role === 'bus' ? 'bus' : role === 'mid' ? (g.mine ? 'me' : 'pin') : role === 'end' ? 'flag' : '');
        const clock = row.at == null ? '' : `${row.kind === 'anchor' ? '' : '≈ '}${fmtClock(row.at)}`;
        r.sub.textContent = role === 'mid' ? `${g.mine ? t('η στάση σου') : t('επόμενη στάση')} · ${clock}` : '';
        r.when.textContent = role === 'mid' ? etaTxt(row.etaSec)
          : role === 'bus' ? (tl.seg < 0 ? etaTxt(row.etaSec) : tl.t < 0.3 ? t('τώρα') : t('πέρασε')) : clock;
        if (role === 'mid') r.li.setAttribute('aria-current', 'step');
      }
      // the folded stops, one button per gap
      const counts = g ? [busAt < 0 ? 0 : mid - busAt - 1, n - 2 - mid] : [0, 0];
      folds.forEach((f, k) => {
        f.li.hidden = counts[k] < 1;
        if (counts[k] < 1) return;
        const before = rowEls[(k ? mid : busAt) + 1].li;
        if (f.li.nextSibling !== before) list.insertBefore(f.li, before);
        f.label.textContent = tn(counts[k], '{n} στάση', '{n} στάσεις');
        f.btn.setAttribute('aria-expanded', String(open[k]));
      });
    }

    // footer + legend (behind "⋯")
    const bits = [];
    if (st.data) bits.push(t('Ενημερώθηκε πριν {age}', { age: ageWords(age) }));
    if (st.loading) bits.push(t('ανανέωση…'));
    foot.textContent = bits.join(' · ');
    foot.hidden = !bits.length;
    legend.textContent = tl
      ? t('Μόνο η ώρα στη στάση «{name}» προέρχεται από live δεδομένα. Οι υπόλοιπες ώρες είναι εκτίμηση από τυπικούς χρόνους διαδρομής, όχι πρόγραμμα.', { name: nameOf(found.stop) })
      : t('Οι ώρες υπολογίζονται από live δεδομένα στάσης και τυπικούς χρόνους διαδρομής (εκτίμηση), όχι από πρόγραμμα.');
    pushMap();
  }

  // ---- map ----
  function drawRoute() {
    if (!route) return;
    const pts = route.stops.map((c) => data.stopByCode.get(c)).filter(Boolean);
    const stopLine = pts.map((s) => [s.lng, s.lat]);
    const color = (line() || {}).color;
    onMap((m) => m.setOverlay('bus', routeFc(stopLine, route.code), { kind: 'route', color }));
    const code = route.code;
    shapes().then((sh) => {
      const coords = validShape(sh && sh[code]);
      if (dead || !coords || !route || route.code !== code) return;
      onMap((m) => m.setOverlay('bus', routeFc(coords, code), { kind: 'route', color: (line() || {}).color }));
    });
  }

  function pushMap() {
    const l = line();
    const showBus = !!found && !gone && found.v.live && Number.isFinite(found.v.lat);
    // `key` (not vehicleCode) so the marker glides between polls but is not clickable here
    onMap((m) => m.setVehicles('bus', showBus
      ? [{ key: 'bus', lat: found.v.lat, lng: found.v.lng, lineCode: found.v.lineCode, color: found.v.color || (l && l.color) || '#757575', textColor: found.v.textColor || (l && l.textColor) || '#fff' }]
      : []));
    if (!route || !tl) { if (markersKey) { markersKey = ''; onMap((m) => m.clearMarkers('bus-stops')); } return; }
    const key = `${route.code}|${tl.next}|${tl.anchor}`;
    if (key !== markersKey) {
      markersKey = key;
      const n = route.stops.length;
      const ms = [];
      for (let i = tl.next; i < n; i++) {
        const s = data.stopByCode.get(route.stops[i]);
        if (!s) continue;
        const last = i === n - 1;
        ms.push({ lat: s.lat, lng: s.lng, kind: last ? 'dest' : 'origin', label: last || i === tl.anchor ? s.displayName : undefined });
      }
      onMap((m) => m.setMarkers('bus-stops', ms));
    }
    if (!fitted) {
      fitted = true;
      const pts = route.stops.slice(Math.max(0, tl.next)).map((c) => data.stopByCode.get(c)).filter(Boolean).map((s) => ({ lat: s.lat, lng: s.lng }));
      if (showBus) pts.push({ lat: found.v.lat, lng: found.v.lng });
      if (pts.length) onMap((m) => m.fitTo(pts, { maxZoom: 16 }));
    }
  }

  // ---- data ----
  function startPoller(code) {
    if (poller) poller.destroy();
    anchorCode = code;
    lastFetched = 0;
    st = { data: null, error: null, loading: true, nextAt: 0 };
    poller = createLivePoller(code, (s) => {
      if (dead) return;
      st = s;
      if (s.data && s.data.fetchedAt !== lastFetched) { lastFetched = s.data.fetchedAt; handle(s.data); }
      paint(Date.now());
    });
    onMap((m) => m.highlightStop(code));
  }

  function handle(d) {
    const v = d.vehicles.find((x) => x.vehicleCode === vehicleCode);
    if (v) {
      misses = 0;
      gone = false;
      if (!route) {
        route = data.routeByCode.get(v.routeCode) || null;
        if (route) { buildRows(); drawRoute(); }
      }
      const pts = route ? route.stops.map((c) => data.stopByCode.get(c)).filter(Boolean) : null;
      found = { v, fetchedAt: d.fetchedAt, stop: anchorCode, pos: v.live && pts ? locateOnRoute(pts, v) : null };
      return;
    }
    // Not in this stop's list. If it was due here about now it has passed: follow it to the next stop on the route.
    if (found && route && misses < 3) {
      const due = found.fetchedAt + found.v.etaSec * 1000;
      const idx = route.stops.lastIndexOf(anchorCode);
      if (idx >= 0 && idx < route.stops.length - 1 && Date.now() >= due - 45000) {
        misses++;
        // keep the last sighting (now anchored at the old stop) until the next stop's data arrives
        startPoller(route.stops[idx + 1]);
        return;
      }
    }
    gone = true;
  }

  // ---- clock ----
  function onVisibility() {
    clearInterval(timer);
    timer = null;
    if (document.visibilityState !== 'visible') return;
    paint(Date.now());
    timer = setInterval(() => paint(Date.now()), TICK_MS);
  }
  document.addEventListener('visibilitychange', onVisibility);

  // ---- go ----
  buildRows();
  paintHead();
  drawRoute();
  if (anchorCode) startPoller(anchorCode);
  onVisibility();
  try { ctx.sheet && ctx.sheet.snap('half'); } catch { /* ignore */ }

  return {
    destroy() {
      dead = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      tMO.disconnect();
      sheetEl?.removeEventListener('sheet:upper', onUpper);
      sheetEl?.removeEventListener('sheet:leave-full', onLeaveUp);
      document.fonts?.removeEventListener('loadingdone', fitName);
      if (poller) poller.destroy();
      mapQ = mapQ.then(() => {
        try { if (ctx.map) { ctx.map.clearVehicles('bus'); ctx.map.clearOverlay('bus'); ctx.map.clearMarkers('bus-stops'); ctx.map.highlightStop(null); } } catch (e) { console.warn('map', e); }
      });
      root.remove();
    },
  };
}
