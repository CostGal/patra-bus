// Step by step (TEL-499): the chosen trip as one step at a time: wait for the bus, ride it, get off, walk the rest.
// It moves on by itself only when the phone's position makes it certain; «Ανέβηκα» / «Κατέβηκα» always work.
// The position is compared with the stops here, on the device, and only when location is already allowed: this file asks
// for no permission and sends nothing (CLAUDE.md rule 6). It polls the stop where you wait, then the one where you get off
// and, with a change ahead, the one of the next bus: two at most.
// When the trip goes wrong (TEL-514: the bus has gone, it runs late, the change is lost) it says so, only as far as the
// answers of the stops prove it (js/trip-rescue.js), and offers the next bus or another route. The rider's tap decides.
// Pure logic first (tests/guide.test.mjs), then the view. Styles: css/trip.css (tg-).
import { h, icon, fmtClock } from './ui.js';
import { t, tn, etaTxt, etaSay, etaWords, ageWords } from './i18n.js';
import { haversine, closestOnPath, fmtDist } from './geo.js';
import { createLivePoller } from './api.js';
import { walkEstimate } from './walk.js';
import { track, follow, stateOf, isGone, lateSec, nextOf, boardedBus, changeNow, judge, offers, LATE_SEC } from './trip-rescue.js';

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
const LATE_PLAN_SEC = 300; // so late that another route may be better
const REPLAN_MS = 180000; // your bus lost this much more since: the other routes are not the same any more
const SHORT_REACH_SEC = 90; // you would get there this much after the bus: walking faster does not save it
const AGAIN_MS = 120000; // the other routes are this old: a button looks again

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

// Too far to catch the bus at `at` (ms)? fix: a good position. Not while it moves as fast as a bus: you may be on it.
export const outOfReach = (fix, stop, at, now) => !!fix && !((fix.speed ?? 0) >= RIDING_MPS) && haversine(fix, stop) > NEAR_M
  && walkEstimate(fix, stop).seconds > (at - now) / 1000 + SHORT_REACH_SEC;

// ---------------------------------------------------------------- view

// opts: { data, location, badge(code), dest, setTitle(text), say(text), onStage(stage, fix), onMove(legIndex, fix), onEnd(),
//   rescue: { fromHere(point), onBoard(bus) } → Promise<{ itineraries, nextBus }> (js/app.js),
//   onSwitch(itinerary, aboard): the rider took another route; aboard: { boarded: the code of the bus they are on, or null }, null when they are not on one }
export function mountGuide(container, it, { data, location, badge, dest, setTitle, say, onStage, onMove, onEnd, rescue = null, onSwitch = null, aboard = null }) {
  const stages = guideStages(it);
  let at = 0, dead = false;
  let ride = null, memo = {}, seen = {}, boardedAt = 0, boarded = null, lastFix = null, lastSaid = '';
  const pollers = new Map(), answers = new Map(); // stop code → its poller, and its last answer
  const tracks = new Map(); // leg index → the bus we wait for there (js/trip-rescue.js)
  let change = {}, reach = { hits: 0 }, held = null; // held: the trouble on screen
  let plan = null; // the other routes for that trouble: { key, busy, its, nextBus, at, arriveAt: when your bus was to come }
  let helpKey = '';

  const steps = [...(it.legs[0].kind === 'walk' && it.legs[0].seconds > 30 ? ['walk'] : []), ...it.legs.filter((l) => l.kind === 'bus').map(() => 'bus'), 'flag'];
  const row = h('ol', { class: 'tg-steps', 'aria-hidden': 'true' }, steps.map((n) => h('li', {}, icon(n))));
  const main = h('div', { class: 'tg-main' });
  const help = h('div', { class: 'tg-help', hidden: true });
  const btn = h('button', { type: 'button', class: 'g-pill primary tg-btn', onclick: () => next() }, h('span', {}));
  const root = h('section', { class: 'tg', 'aria-label': t('Βήμα βήμα') }, row, main, help, btn, h('span', { 'data-mid-end': '1', 'aria-hidden': 'true' }));
  container.append(root);

  const fixNow = (now) => goodFix(location?.current, now);
  const stage = () => stages[at];
  // the step whose bus we follow: the one we wait for, or on a bus the one after the change; null: none
  const ahead = () => (stage().kind === 'wait' ? stage() : stage().kind === 'ride' && stages[at + 1].kind === 'wait' ? stages[at + 1] : null);
  const trackOf = (s) => tracks.get(s.legIndex) || tracks.set(s.legIndex, track(s.leg)).get(s.legIndex);
  const freshAt = (code, now) => { const a = answers.get(code); return a && now - a.fetchedAt < LIVE_FRESH_MS ? a : null; };
  const walkTo = (s) => { const w = it.legs[s.legIndex - 1]; return w?.kind === 'walk' ? w.seconds : 0; }; // on foot to its stop

  function listen(codes) {
    for (const [c, p] of pollers) if (!codes.includes(c)) { p.destroy(); pollers.delete(c); }
    for (const c of codes) {
      if (pollers.has(c)) continue;
      pollers.set(c, createLivePoller(c, (s) => {
        if (dead || !s.data || answers.get(c) === s.data) return;
        answers.set(c, s.data);
        heard(c);
        paint();
      }));
    }
  }
  // A new answer of the stop where our next bus comes
  function heard(code) {
    const s = ahead(), now = Date.now();
    if (s?.leg.board.code !== code) return;
    const m = follow(trackOf(s), answers.get(code), s === stage() ? now : arrival(now).at + (walkTo(s) + 60) * 1000);
    if (s === stage() && m.at != null && !m.misses) Object.assign(s.leg, { departAt: m.at, departSource: m.live ? 'live' : 'scheduled', vehicleCode: m.code });
  }
  // Our bus in a fresh answer of the stop where you get off: only by its own code, never another bus of the line.
  function mine(now) {
    const a = boarded ? freshAt(stage().leg.alight.code, now) : null;
    const v = a?.vehicles.find((x) => x.vehicleCode === boarded && x.live);
    return v ? { v, fetchedAt: a.fetchedAt } : null;
  }
  // When you get off: { at, live }. Live only from the bus itself; else from where you are, else from when you got on.
  function arrival(now) {
    const leg = stage().leg, m = mine(now), seg = memo.seg || 0;
    if (m) return { at: m.fetchedAt + m.v.etaSec * 1000, live: true, stamp: m.fetchedAt };
    if (ride && seg && fixNow(now)) return { at: now + ride.legSec.slice(seg).reduce((a, b) => a + (b > 0 ? b : 60), 0) * 1000, live: false };
    return { at: Math.max(now, boardedAt + (leg.rideSec ?? leg.rideEstSec ?? 0) * 1000), live: false };
  }

  function enter() {
    const s = stage();
    seen = {}; memo = {}; change = {}; reach = { hits: 0 }; held = null; plan = null;
    ride = s.leg?.kind === 'bus' ? rideStops(s.leg, data) : null;
    const a = ahead();
    if (a && a === s) { const m = trackOf(s); m.first = m.at; } // «later» counts from what this step says first
    listen([...new Set([...(s.kind === 'ride' ? [s.leg.alight.code] : []), ...(a ? [a.leg.board.code] : [])])]);
    if (a && answers.has(a.leg.board.code)) heard(a.leg.board.code);
    paint();
    onStage?.(s, fixNow(Date.now()));
  }
  function next() {
    if (dead) return;
    if (at >= stages.length - 1) { onEnd?.(); return; }
    const s = stage();
    if (s.kind === 'wait') { // which bus was it? the one at the stop now, also when ours has just gone from the list
      const now = Date.now(), b = boardedBus(trackOf(s), freshAt(s.leg.board.code, now), now);
      boardedAt = now;
      boarded = b?.code || null;
      if (b) Object.assign(s.leg, { departAt: b.at, departSource: b.live ? 'live' : 'scheduled', vehicleCode: b.code });
    }
    at++;
    enter();
  }

  // ---- trouble (TEL-514) ----
  // { kind, key, … } or null. Without a fresh answer nothing new is claimed: what was said stays.
  function troubleOf(now, fix) {
    const s = ahead();
    if (!s) return null;
    const m = trackOf(s), a = freshAt(s.leg.board.code, now);
    if (!a) return held;
    const id = m.code || 'bus';
    if (s !== stage()) {
      const arr = arrival(now);
      const c = judge(change, changeNow({ arrive: arr, b: m, walkSec: walkTo(s), now }), arr.live ? Math.min(arr.stamp, a.fetchedAt) : a.fetchedAt);
      return c && c.kind !== 'ok' ? { ...c, key: `${c.kind}:${id}`, arriveAt: arr.at } : null;
    }
    const st = stateOf(m, now);
    if (isGone(st)) return { kind: st, key: `gone:${id}` };
    if (m.at != null && fix && fix.ts !== reach.ts) {
      reach.ts = fix.ts;
      reach.hits = outOfReach(fix, s.leg.board, m.at, now) ? reach.hits + 1 : 0;
    }
    if (reach.hits >= HITS) return { kind: 'cant', key: `cant:${id}` };
    if (st === 'overdue') return { kind: 'overdue', key: 'overdue' };
    const sec = lateSec(m);
    return sec >= LATE_SEC ? { kind: 'late', key: `late:${id}`, sec } : null;
  }
  const asksRoute = (x) => isGone(x.kind) || x.kind === 'cant' || x.kind === 'lost' || (x.kind === 'late' && x.sec >= LATE_PLAN_SEC);

  // Other routes: asked once when the trouble starts, again when your bus falls well behind that, else only with a tap.
  // Never on every position.
  async function findRoutes(x, fix) {
    const s = stage(), now = Date.now(), p = (plan = { key: x.key, busy: true, its: [], nextBus: null, at: now, arriveAt: x.arriveAt });
    try {
      let res;
      if (s.kind === 'ride') {
        const arr = arrival(now), known = fix || mine(now); // which stop the bus has passed: only when it is seen
        res = await rescue.onBoard({ routeCode: s.leg.routeCode, alightIndex: s.leg.alightIndex, alightCode: s.leg.alight.code,
          at: arr.at, live: arr.live, vehicleCode: boarded, passed: known ? s.leg.boardIndex + (memo.seg || 0) : -1 });
      } else {
        const from = fix || s.leg.board; // without a position: the stop where the app said to wait
        res = await rescue.fromHere({ lat: from.lat, lng: from.lng });
      }
      Object.assign(p, { its: res?.itineraries || [], nextBus: res?.nextBus || null });
    } catch (err) { if (err?.name !== 'AbortError') console.warn('[guide]', err); }
    p.busy = false;
    if (!dead && plan === p) paint();
  }

  const busesOf = (x) => x.legs.filter((l) => l.kind === 'bus');
  // When the trip ends if the bus of step s leaves at `ms`; null when a change after it decides that and is not known.
  function endWith(s, ms, code) {
    const leg = s.leg, last = it.legs.at(-1);
    if (busesOf(it).at(-1) === leg) return ms + ((leg.rideSec ?? leg.rideEstSec) + (last.kind === 'walk' ? last.seconds : 0)) * 1000;
    return plan?.its.find((x) => code && busesOf(x)[0]?.vehicleCode === code)?.arriveAt ?? null;
  }
  function rowsFor(x, now, fix) {
    const s = ahead(), leg = s.leg, m = trackOf(s), riding = s !== stage();
    // not the trips that count on the very bus that is lost
    const its = (plan?.key === x.key ? plan.its : []).filter((y) => {
      const b = busesOf(y)[riding ? 1 : 0];
      return !b || b.routeCode !== leg.routeCode || (b.vehicleCode && m.code ? b.vehicleCode !== m.code : Math.abs(b.departAt - m.at) >= 120000);
    });
    if (x.kind === 'late') {
      const current = endWith(s, m.at, m.code);
      return current == null ? [] : offers({ its, current, now });
    }
    const after = riding ? x.arriveAt + (walkTo(s) + 60) * 1000 : now + (fix ? walkEstimate(fix, leg.board).seconds * 1000 : 0);
    const n = nextOf(m, freshAt(leg.board.code, now), after);
    return offers({ next: n && { ...n, arriveAt: endWith(s, n.at, n.code) }, its, riding, shiftMs: riding && plan ? x.arriveAt - plan.arriveAt : 0, now });
  }
  // The rider's tap: go on with that bus, or with that route.
  function take(r) {
    if (dead) return;
    const s = ahead();
    if (r.kind === 'route') { onSwitch?.(r.it, s === stage() ? null : { boarded }); return; }
    Object.assign(s.leg, { departAt: r.bus.at, departSource: r.bus.live ? 'live' : 'scheduled', vehicleCode: r.bus.code });
    tracks.delete(s.legIndex);
    if (answers.has(s.leg.board.code)) follow(trackOf(s), answers.get(s.leg.board.code));
    change = {}; reach = { hits: 0 }; held = null; plan = null;
    paint();
    if (!btn.hidden) btn.focus({ preventScroll: true });
  }

  const flag = (live) => (live ? h('span', { class: 'tripv-flag is-live' }, h('span', { class: 'atile-dot' }), t('LIVE')) : h('span', { class: 'tripv-flag' }, t('ΠΡΟΓΡ.')));
  // One way on: the bus and in how long, what to do for it, and when you arrive.
  function rowEl(r, now) {
    const riding = stage().kind === 'ride', here = riding ? stage().leg.alight.code : stage().leg.board.code;
    const all = r.it ? busesOf(r.it) : [], buses = riding ? all.slice(1) : all;
    const b = r.bus || (buses[0] && { at: buses[0].departAt, live: buses[0].departSource === 'live' });
    const lines = r.bus ? [ahead().leg.lineCode] : buses.map((l) => l.lineCode);
    const stop = riding ? all[0]?.alight : all[0]?.board;
    const what = r.bus ? t('Το επόμενο') : !stop || stop.code === here ? t('Άλλη διαδρομή') : riding ? t('Κατέβα «{stop}»', { stop: stop.displayName }) : t('από «{stop}»', { stop: stop.displayName });
    const foot = b ? 0 : roundMin(r.it.legs.reduce((sum, l) => sum + (l.kind === 'walk' ? l.seconds : 0), 0));
    return h('button', { type: 'button', class: 'tg-alt', 'data-key': r.kind, onclick: () => take(r) },
      h('span', { class: 'tg-alt-top' }, ...(b ? lines.map((l) => badge(l)) : [icon('walk')]),
        h('span', { class: `tg-alt-in tabular${b?.live ? ' is-live' : ''}` }, etaTxt(b ? Math.max(0, (b.at - now) / 1000) : foot)), b ? flag(b.live) : null),
      h('span', { class: 'tg-alt-sub' }, what),
      r.arriveAt == null ? null : h('span', { class: 'tg-alt-end tabular' }, h('span', {}, t('φτάνεις')), h('b', {}, fmtClock(r.arriveAt))),
      icon('chevron'));
  }

  // The words of the trouble: { title: of the card, or null when it stays as it was, head, text }
  function wordsOf(x, now) {
    const s = ahead(), m = trackOf(s), line = s.leg.lineCode, clock = m.at == null ? '' : fmtClock(m.at);
    switch (x.kind) {
      case 'passed': return { title: t('Πέρασε το {line};', { line }), text: t('Δεν φαίνεται πια στη στάση. Αν είσαι μέσα, πάτα «Ανέβηκα».') };
      case 'unshown': return { title: t('Δεν φάνηκε το {line}', { line }), text: t('Το πρόγραμμα έλεγε {clock}. Μάλλον αργεί ή δεν έρχεται.', { clock }) };
      case 'unseen': return { title: t('Χάθηκε το {line}', { line }), text: `${t('Η στάση δεν το δείχνει πια.')} ${t('Μπορεί να μην έρθει.')}` };
      case 'cant': return { title: t('Μάλλον χάνεις το {line}', { line }), text: t('Είσαι μακριά από τη στάση.') };
      case 'overdue': return { title: null, text: t('Η ώρα {clock} ήταν από το πρόγραμμα. Μπορεί να αργεί.', { clock }) };
      case 'late': return { title: null, text: t('Έρχεται {dur} πιο αργά', { dur: mins(x.sec) }) };
      default: {
        const facts = isGone(stateOf(m, now)) ? t('Η στάση δεν το δείχνει πια.')
          : t('Φεύγει στις {clock}, είσαι εκεί στις {mine}.', { clock, mine: fmtClock(x.arriveAt + walkTo(s) * 1000) });
        if (x.kind === 'tight') return { title: null, head: t('Οριακή αλλαγή για το {line}.', { line }), text: facts };
        return { title: x.sure ? t('Χάνεις το {line}', { line }) : t('Μάλλον χάνεις το {line}', { line }), text: facts };
      }
    }
  }

  // The box under the step. Drawn again only when something in it changed, so a tap never lands on a replaced button.
  function paintHelp(x, words, now, fix) {
    const kids = [];
    if (x) {
      kids.push(h('p', { class: 'tg-why' }, icon('alert'), h('span', {}, words.head ? h('b', {}, `${words.head} `) : null, words.text)));
      if (rescue && asksRoute(x)) {
        const rows = rowsFor(x, now, fix), busy = !!plan?.busy, late = x.kind === 'late', later = plan?.nextBus;
        kids.push(...rows.map((r) => rowEl(r, now)));
        if (busy) kids.push(h('p', { class: 'tg-wait' }, t('Ψάχνω άλλη διαδρομή…')));
        else if (!rows.length && !late) {
          kids.push(later ? h('p', { class: 'tg-alt is-text' }, h('span', { class: 'tg-alt-top' }, badge(later.lineCode), t('Επόμενο στις {clock}', { clock: `~${fmtClock(later.at)}` })),
            h('span', { class: 'tg-alt-sub' }, t('από «{stop}»', { stop: later.boardName }))) : h('p', { class: 'tg-wait' }, t('Δεν βρήκα άλλη διαδρομή τώρα.')));
        }
        if (!busy && plan && rows.length < 2 && (now - plan.at > AGAIN_MS || (!rows.length && !late))) {
          kids.push(h('button', { type: 'button', class: 'tripv-pill', 'data-key': 'again', onclick: () => { findRoutes(x, fixNow(Date.now())); paint(); } }, icon('route'), h('span', {}, t('Ψάξε ξανά'))));
        }
      }
    }
    const key = `${plan?.at || ''}|${kids.map((k) => k.textContent).join('|')}`;
    help.hidden = !kids.length;
    if (key === helpKey) return;
    helpKey = key;
    const had = help.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    help.replaceChildren(...kids);
    if (had) (help.querySelector(`[data-key="${had}"]`) || btn).focus({ preventScroll: true });
  }

  const big = (text, cls = '') => h('div', { class: `tg-big tabular${cls}` }, text);
  const name = (text) => h('div', { class: 'tg-name' }, text);
  const sub = (text) => (text ? h('div', { class: 'tg-sub tabular' }, text) : null);
  function dots(left) {
    return h('div', { class: 'tg-track', 'aria-hidden': 'true' }, h('span', { class: 'tg-ico' }, icon('bus')),
      ...Array.from({ length: Math.min(3, left - 1) }, () => h('i', {})), h('span', { class: 'tg-ico' }, icon('flag')));
  }

  function paint() {
    if (dead) return;
    const now = Date.now(), s = stage(), fix = fixNow(now);
    let title = '', kids = [], label = '', on = steps.length - 1, last = false;
    const busNo = stages.slice(0, at + 1).filter((x) => x.kind === 'wait').length - 1; // which bus of the trip
    const busIcon = steps.indexOf('bus') + Math.max(0, busNo);
    const bus = s.kind === 'ride' ? mine(now) : null;
    const c = ride && s.kind === 'ride' ? stopsLeft({ ride, fix, bus: bus?.v || null, boardedAt, now, memo }) : null;
    const x = (held = troubleOf(now, fix));
    if (!x) plan = null;
    else if (rescue && asksRoute(x) && (plan?.key !== x.key || (!plan.busy && x.arriveAt - plan.arriveAt >= REPLAN_MS))) findRoutes(x, fix);
    const words = x && wordsOf(x, now);
    if (s.kind === 'wait') {
      const far = !!fix && haversine(fix, s.leg.board) > NEAR_M;
      const first = it.legs[s.legIndex - 1]?.kind === 'walk' ? it.legs[s.legIndex - 1] : null;
      title = far ? t('Πήγαινε στη στάση') : t('Περίμενε');
      on = busNo === 0 && steps[0] === 'walk' ? 0 : busIcon;
      const sec = s.leg.departAt == null ? null : (s.leg.departAt - now) / 1000;
      const from = answers.get(s.leg.board.code)?.fetchedAt ?? s.leg.fetchedAt;
      const old = from && now - from > LIVE_FRESH_MS ? now - from : 0; // an old answer is not live any more
      const live = s.leg.departSource === 'live';
      const gone = !!x && isGone(x.kind); // no countdown to a bus that is not there
      kids = [gone ? null : h('div', { class: 'tg-hero' }, badge(s.leg.lineCode), big(sec == null ? '–' : etaTxt(Math.max(0, sec)), live && !old ? ' is-live' : ''),
        sec == null || (live && old) ? null : flag(live)),
      name(s.leg.board.displayName), gone ? null : sub(sec == null ? t('Χωρίς δρομολόγιο τώρα') : old ? t('Ενημερώθηκε πριν {age}', { age: ageWords(old / 1000) }) : far && first && !x ? t('{dur} περπάτημα', { dur: mins(first.seconds) }) : null)];
      label = t('Ανέβηκα');
    } else if (s.kind === 'ride') {
      const sure = !!c && c.source !== 'est';
      last = sure && c.left <= 1;
      on = last ? steps.length - 1 : busIcon;
      title = last ? t('Κατέβα') : t('Μέσα στο {line}', { line: s.leg.lineCode });
      const off = bus ? bus.fetchedAt + bus.v.etaSec * 1000 : s.leg.arriveAt;
      const nx = stages[at + 1];
      const after = nx.kind === 'walk' ? t('μετά {dur} περπάτημα', { dur: mins(nx.leg.seconds) })
        : nx.kind === 'wait' ? t('μετά το {line}', { line: nx.leg.lineCode }) : null;
      kids = [big(last ? t('Επόμενη') : c ? `${sure ? '' : '≈ '}${tn(c.left, '{n} στάση', '{n} στάσεις')}` : off ? etaTxt(Math.max(0, (off - now) / 1000)) : '–', ' is-words is-live'),
        name(s.leg.alight.displayName), sub(x ? null : last ? after : off ? t('φτάνεις {clock}', { clock: fmtClock(off) }) : null), last ? null : dots(c ? c.left : 4)];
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
    if (words?.title && !last) title = words.title; // «Κατέβα» comes before everything
    paintHelp(x, words, now, fix);
    root.classList.toggle('has-help', !help.hidden);
    [...row.children].forEach((li, i) => { li.className = i === on ? 'on' : i < on ? 'past' : ''; });
    main.replaceChildren(...kids.filter(Boolean));
    btn.hidden = !label;
    btn.firstChild.textContent = label;
    setTitle(title);
    const saidKey = `${title}|${x?.kind || ''}`;
    if (saidKey !== lastSaid) {
      lastSaid = saidKey;
      say(words ? [title, words.head, words.text].filter(Boolean).join('. ') : s.kind === 'wait' && s.leg.departAt != null ? `${title}. ${s.leg.lineCode}: ${etaSay((s.leg.departAt - now) / 1000)}` : title);
    }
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

  if (aboard) { at = 1; boardedAt = stages[1].leg.departAt; boarded = aboard.boarded; } // another route, taken inside the bus: go on riding it
  enter();
  return {
    tick: paint,
    destroy() { dead = true; off?.(); for (const p of pollers.values()) p.destroy(); root.remove(); },
  };
}
