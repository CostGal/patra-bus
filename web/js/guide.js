// Step by step (TEL-499): the chosen trip as one step at a time: wait for the bus, ride it, get off, walk the rest.
// It moves on by itself only when the phone's position makes it certain; «Ανέβηκα» / «Κατέβηκα» always work.
// The position is compared with the stops here, on the device, and only when location is already allowed: this file asks
// for no permission and sends nothing (CLAUDE.md rule 6). It polls ONE stop at a time: where you wait, then where you
// get off. Pure logic first (tests/guide.test.mjs), then the view. Styles: css/trip.css (tg-).
import { h, icon, fmtClock } from './ui.js';
import { t, tn, etaTxt, etaSay, etaWords } from './i18n.js';
import { haversine, closestOnPath, fmtDist } from './geo.js';
import { createLivePoller } from './api.js';

const MIN_LAST_WALK_M = 25; // as the trip's steps: a shorter last walk is not a step
const FIX_FRESH_MS = 30000, FIX_MAX_ACC_M = 60;
const NEAR_M = 80; // "at the stop"
const ON_ROUTE_M = 80; // farther than this from the bus's way: not on this bus
const LEFT_STOP_M = 150; // this far from the stop, at a bus's speed: you are on it
const RIDING_MPS = 3.5; // 12.6 km/h
const WALKING_MPS = 2.2;
const OFF_ROUTE_M = 35;
const ARRIVED_M = 40;
const HITS = 2; // the same answer twice in a row before it moves on by itself
const LIVE_FRESH_MS = 60000;

const ll = (s) => [s.lng, s.lat];
const roundMin = (sec) => Math.max(1, Math.round(sec / 60)) * 60; // a walk in whole minutes, as the trip's card
const mins = (sec) => etaWords(roundMin(sec));

// ---------------------------------------------------------------- pure logic

// [{ kind: 'wait' | 'ride' | 'walk' | 'done', leg, legIndex }]
export function guideStages(it) {
  const out = [];
  it.legs.forEach((leg, i) => {
    if (leg.kind === 'bus') out.push({ kind: 'wait', leg, legIndex: i }, { kind: 'ride', leg, legIndex: i });
    else if (it.kind === 'walk' || (i === it.legs.length - 1 && (leg.meters ?? 0) >= MIN_LAST_WALK_M)) out.push({ kind: 'walk', leg, legIndex: i });
  });
  out.push({ kind: 'done', leg: null, legIndex: it.legs.length });
  return out;
}

// A position good enough to decide with: a real GPS fix, recent and precise. A point chosen by hand is not where you are.
export const goodFix = (fix, now = Date.now()) => (fix && fix.source === 'gps' && now - fix.ts < FIX_FRESH_MS && (fix.accuracy ?? 999) <= FIX_MAX_ACC_M ? fix : null);

// The stops of the ride, board … alight.
export const rideStops = (leg, data) => {
  const route = data.routeByCode.get(String(leg.routeCode));
  if (!route || leg.orderEstimated) return null;
  const codes = route.stops.slice(leg.boardIndex, leg.alightIndex + 1);
  const pts = codes.map((c) => data.stopByCode.get(String(c)));
  return pts.length > 1 && pts.every((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng))
    ? { pts, legSec: (route.legSec || []).slice(leg.boardIndex, leg.alightIndex) } : null;
};

// The last stop passed (index in pts), looking only a little ahead of the last answer: a road used twice (a loop, a
// hairpin) cannot jump the count. null when the point is not on the way.
export function passedAt(pts, p, from = 0, maxM = 250) {
  const lo = Math.max(0, Math.min(from, pts.length - 2));
  const near = closestOnPath(pts.slice(lo, lo + 6).map(ll), p);
  // the phone was locked for a while: look at the whole rest of the way
  const c = near && near.meters <= maxM ? near : closestOnPath(pts.slice(lo).map(ll), p);
  if (!c || c.meters > maxM) return null;
  return lo + c.index;
}

// How many stops until you get off (1 = the next one), from the best thing known: your position, the bus's live
// position, else the typical times since you got on (source 'est': shown with "≈").
// memo = { seg }: kept by the caller for the ride; the count never goes back up.
export function stopsLeft({ ride, fix, bus, boardedAt, now, memo }) {
  const n = ride.pts.length;
  const done = (seg, source) => { memo.seg = Math.max(memo.seg || 0, Math.min(seg, n - 2)); return { left: n - 1 - memo.seg, source }; };
  if (fix) { const s = passedAt(ride.pts, fix, memo.seg || 0); if (s != null) return done(s, 'you'); }
  if (bus) { const s = passedAt(ride.pts, bus, memo.seg || 0); if (s != null) return done(s, 'live'); }
  let sec = (now - boardedAt) / 1000, seg = 0;
  while (seg < n - 2 && sec >= (ride.legSec[seg] > 0 ? ride.legSec[seg] : 60)) { sec -= ride.legSec[seg] > 0 ? ride.legSec[seg] : 60; seg++; }
  return { left: n - 1 - Math.max(seg, memo.seg || 0), source: 'est' }; // an estimate is not remembered as passed
}

// Should this step end by itself? seen = { near, hits }: kept by the caller for the step. True only after the same
// certain answer twice in a row.
export function stepOver({ stage, next, ride, fix, now, seen }) {
  if (!fix) return false;
  const hit = (ok) => { seen.hits = ok ? (seen.hits || 0) + 1 : 0; return seen.hits >= HITS; };
  if (stage.kind === 'walk') return hit(haversine(fix, stage.leg.to) <= ARRIVED_M);
  if (!ride) return false;
  const path = ride.pts.map(ll);
  if (stage.kind === 'wait') {
    const d = haversine(fix, stage.leg.board);
    if (d <= NEAR_M) seen.near = true;
    if (stage.leg.departAt != null && now < stage.leg.departAt - 120000) return hit(false); // no bus of ours has come yet
    return hit(!!seen.near && d >= LEFT_STOP_M && (fix.speed ?? 0) >= RIDING_MPS && closestOnPath(path, fix).meters <= ON_ROUTE_M);
  }
  if (stage.kind === 'ride') {
    const d = haversine(fix, stage.leg.alight);
    if (d <= NEAR_M) seen.near = true;
    // on foot, away from the bus's way: it is not the bus waiting at a light. Along the same road only the button says it.
    return hit(!!seen.near && next?.kind !== 'wait' && fix.speed != null && fix.speed < WALKING_MPS && d >= ARRIVED_M && closestOnPath(path, fix).meters >= OFF_ROUTE_M);
  }
  return false;
}

// The bus to wait for in a stop's live answer: the one of the trip, else the first of the same route.
export function pickBus(leg, vehicles) {
  const mine = vehicles.filter((v) => v.routeCode === leg.routeCode).sort((a, b) => a.etaSec - b.etaSec);
  return mine.find((v) => leg.vehicleCode && v.vehicleCode === leg.vehicleCode) || mine[0] || null;
}

// ---------------------------------------------------------------- view

// opts: { data, location, badge(code), dest, setTitle(text), say(text), onStage(stage, fix), onMove(legIndex, fix), onEnd() }
export function mountGuide(container, it, { data, location, badge, dest, setTitle, say, onStage, onMove, onEnd }) {
  const stages = guideStages(it);
  let at = 0, dead = false;
  let poller = null, live = null; // live = { vehicle, fetchedAt } of our bus at the stop we poll, or null
  let ride = null, memo = {}, seen = {}, boardedAt = 0, boarded = null, lastFix = null, lastSaid = '';

  const steps = [...(it.legs[0].kind === 'walk' ? ['walk'] : []), ...it.legs.filter((l) => l.kind === 'bus').map(() => 'bus'), 'flag'];
  const row = h('ol', { class: 'tg-steps', 'aria-hidden': 'true' }, steps.map((n) => h('li', {}, icon(n))));
  const main = h('div', { class: 'tg-main' });
  const btn = h('button', { type: 'button', class: 'g-pill primary tg-btn', onclick: () => next() }, h('span', {}));
  const root = h('section', { class: 'tg', 'aria-label': t('Βήμα βήμα') }, row, main, btn, h('span', { 'data-mid-end': '1', 'aria-hidden': 'true' }));
  container.append(root);

  const fixNow = (now) => goodFix(location?.current, now);
  const stage = () => stages[at];
  function listen(code) {
    poller?.destroy();
    poller = null; live = null;
    if (code == null) return;
    poller = createLivePoller(code, (s) => {
      if (dead || !s.data) return;
      const leg = stage().leg;
      const v = stage().kind === 'wait' ? pickBus(leg, s.data.vehicles)
        : boarded ? s.data.vehicles.find((x) => x.vehicleCode === boarded) : null;
      live = v ? { v, fetchedAt: s.data.fetchedAt } : null;
      if (v && stage().kind === 'wait') Object.assign(leg, { departAt: s.data.fetchedAt + v.etaSec * 1000, departSource: v.live ? 'live' : 'scheduled', vehicleCode: v.vehicleCode });
      paint();
    });
  }
  function enter() {
    const s = stage();
    seen = {}; memo = {};
    ride = s.leg?.kind === 'bus' ? rideStops(s.leg, data) : null;
    if (s.kind === 'ride') { boardedAt = Date.now(); boarded = s.leg.departSource === 'live' ? s.leg.vehicleCode : null; }
    listen(s.kind === 'wait' ? s.leg.board.code : s.kind === 'ride' ? s.leg.alight.code : null);
    paint();
    onStage?.(s, fixNow(Date.now()));
  }
  function next() {
    if (dead) return;
    if (at >= stages.length - 1) { onEnd?.(); return; }
    at++;
    enter();
  }

  const big = (text, cls = '') => h('div', { class: `tg-big tabular${cls}` }, text);
  const name = (text) => h('div', { class: 'tg-name' }, text);
  const sub = (text) => (text ? h('div', { class: 'tg-sub tabular' }, text) : null);
  function track(left) {
    return h('div', { class: 'tg-track', 'aria-hidden': 'true' }, h('span', { class: 'tg-ico' }, icon('bus')),
      ...Array.from({ length: Math.min(3, left - 1) }, () => h('i', {})), h('span', { class: 'tg-ico' }, icon('flag')));
  }

  function paint() {
    if (dead) return;
    const now = Date.now(), s = stage(), fix = fixNow(now);
    let title = '', kids = [], label = '', on = steps.length - 1;
    const busNo = stages.slice(0, at + 1).filter((x) => x.kind === 'wait').length - 1; // which bus of the trip
    const busIcon = steps.indexOf('bus') + Math.max(0, busNo);
    if (s.kind === 'wait') {
      const far = !!fix && haversine(fix, s.leg.board) > NEAR_M;
      const first = it.legs[s.legIndex - 1]?.kind === 'walk' ? it.legs[s.legIndex - 1] : null;
      title = far ? t('Πήγαινε στη στάση') : t('Περίμενε');
      on = busNo === 0 && steps[0] === 'walk' ? 0 : busIcon;
      const sec = s.leg.departAt == null ? null : (s.leg.departAt - now) / 1000;
      const isLive = s.leg.departSource === 'live';
      kids = [h('div', { class: 'tg-hero' }, badge(s.leg.lineCode), big(sec == null ? '–' : etaTxt(Math.max(0, sec)), isLive ? ' is-live' : ''),
        isLive ? h('span', { class: 'tripv-flag is-live' }, h('span', { class: 'atile-dot' }), t('LIVE')) : sec == null ? null : h('span', { class: 'tripv-flag' }, t('ΠΡΟΓΡ.'))),
      name(s.leg.board.displayName), sub(sec == null ? t('Χωρίς δρομολόγιο τώρα') : far && first ? t('{dur} περπάτημα', { dur: mins(first.seconds) }) : null)];
      label = t('Ανέβηκα');
    } else if (s.kind === 'ride') {
      const fresh = live && now - live.fetchedAt < LIVE_FRESH_MS;
      const bus = fresh && live.v.live ? live.v : null;
      const c = ride ? stopsLeft({ ride, fix, bus, boardedAt, now, memo }) : null;
      const sure = !!c && c.source !== 'est';
      const last = sure && c.left <= 1;
      on = last ? steps.length - 1 : busIcon;
      title = last ? t('Κατέβα') : t('Μέσα στο {line}', { line: s.leg.lineCode });
      const off = live ? live.fetchedAt + live.v.etaSec * 1000 : s.leg.arriveAt;
      const nx = stages[at + 1];
      const after = nx.kind === 'walk' ? t('μετά {dur} περπάτημα', { dur: mins(nx.leg.seconds) })
        : nx.kind === 'wait' ? t('μετά το {line}', { line: nx.leg.lineCode }) : null;
      kids = [big(last ? t('Επόμενη') : c ? `${sure ? '' : '≈ '}${tn(c.left, '{n} στάση', '{n} στάσεις')}` : off ? etaTxt(Math.max(0, (off - now) / 1000)) : '–', ' is-words is-live'),
        name(s.leg.alight.displayName), sub(last ? after : off ? t('φτάνεις {clock}', { clock: fmtClock(off) }) : null), last ? null : track(c ? c.left : 4)];
      label = last || !sure ? t('Κατέβηκα') : ''; // while it is counting for sure, there is nothing to press
    } else if (s.kind === 'walk') {
      title = t('Περπάτα');
      kids = [big(etaTxt(roundMin(s.leg.seconds))), name(dest), sub(fmtDist(fix ? Math.min(s.leg.meters ?? Infinity, haversine(fix, s.leg.to) * 1.3) : s.leg.meters))];
      label = t('Έφτασα');
    } else {
      title = t('Έφτασες');
      kids = [name(dest)];
      label = t('Τέλος');
    }
    [...row.children].forEach((x, i) => { x.className = i === on ? 'on' : i < on ? 'past' : ''; });
    main.replaceChildren(...kids.filter(Boolean));
    btn.hidden = !label;
    btn.firstChild.textContent = label;
    setTitle(title);
    if (title !== lastSaid) { lastSaid = title; say(s.kind === 'wait' && s.leg.departAt != null ? `${title}. ${s.leg.lineCode}: ${etaSay((s.leg.departAt - now) / 1000)}` : title); }
  }

  const off = location?.subscribe?.((raw) => {
    const now = Date.now(), fix = goodFix(raw, now);
    if (dead || !fix || fix === lastFix) return;
    lastFix = fix;
    const s = stage();
    // while waiting, the leg you are on is the walk to the stop
    onMove?.(s.kind === 'wait' && it.legs[s.legIndex - 1]?.kind === 'walk' ? s.legIndex - 1 : s.legIndex, fix);
    if (s.kind !== 'done' && stepOver({ stage: s, next: stages[at + 1], ride, fix, now, seen })) next(); else paint();
  });

  enter();
  return {
    tick: paint,
    destroy() { dead = true; off?.(); poller?.destroy(); root.remove(); },
  };
}
