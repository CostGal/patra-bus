// Trip sheet (TEL-293): when to leave, the options, and the steps in order, for the itineraries of js/trip.js
// (shape on card TEL-290). Styles: css/trip.css (prefix .tripv-). The stop card (js/arrivals-view.js) is the model.
// It finds no trips itself and sends nothing: the wiring card hands in plan(), which calls trip.planTrips().
// A bus says where its time comes from: LIVE, ΠΡΟΓΡ. (timetable) or ΕΚΤΙΜ. (we computed it). Every time in the model
// carries its source; on screen only the option chips mark an estimate (grey, orange (*)); tiles and steps show plain
// numbers, as Google Maps does (TEL-294, Kostas). No ~ anywhere, with one exception:
// A chosen time (TEL-174, «Φύγε στις» / «Φτάσε ως», js/when.js): the times come from the timetable (js/timetable.js), which
// has only the first stop of each line. There the card shows clocks instead of minutes, nothing ticks and nothing is asked
// again; «~» and «περίπου» mark a time at a later stop (Kostas, 2026-12-24).
// No bus soon (TEL-508): planTrips' `nextBus` { at, lineCode, boardName, arriveAt, boardIndex? } or null is the next one of the day.
// Imports: ui, i18n, geo, arrivals-view (arrivalTile), when, timetable, trip (retime, leaveState, reasonsOf) and demo (the ?demo=nobus answers) only (guard: tests/trip-view.test.mjs).
import { h, icon, lineBadge, fmtClock, fitCardName } from './ui.js';
import { t, tn, N_, etaTxt, etaWords } from './i18n.js';
import { fmtDist } from './geo.js';
import { arrivalTile } from './arrivals-view.js';
import { retime, leaveState, reasonsOf } from './trip.js';
import { whenPanel, whenText, dayText, daysFrom } from './when.js';
import { isAtTerminus } from './timetable.js';
import { drawTrip, clearTrip, fadeDone } from './trip-map.js';
import { mountGuide } from './guide.js';
import { demoTrip, demoLate } from './demo.js';

const MAX_OPTS = 3; // option cards
const PLAN_MS = 20000; // plan() again every 20 s while the page is visible, never faster (CLAUDE.md: live ≥ 15 s)
const MIN_LAST_WALK_M = 25; // a last walk shorter than this is not a step
const NEXT_EARLY_MS = 30 * 60000; // «Φύγε στις» for the next bus starts this much before it: time to walk to its stop
const STEP_MS = 5 * 60000; // the wheel's step (js/when.js)

// ---------------------------------------------------------------- the model (no page elements: unit-tested)

const EST = new Set(['estimated', 'estimate']); // times use 'estimated'; walk legs and rideSource use 'estimate'
const srcOf = (s) => (EST.has(s) ? 'estimated' : s || null);

// Minutes rounded up: "7′"; from 60 minutes on "1 ώ 05′".
export function dur(sec) {
  const m = Math.max(0, Math.ceil((Number(sec) || 0) / 60));
  if (m < 60) return `${m}′`;
  return `${Math.floor(m / 60)} ${t('ώ')} ${String(m % 60).padStart(2, '0')}′`;
}
const timeOf = (ms, source) => (ms == null ? null : { text: fmtClock(ms), source: srcOf(source) });
const durOf = (sec, source) => (sec == null ? null : { text: dur(sec), source: srcOf(source) });
// The chip: in how many minutes you arrive, from `now` (the view ticks it every second).
export const etaOf = (it, now = Date.now()) => (it?.arriveAt == null ? null : durOf(Math.max(0, (it.arriveAt - now) / 1000), it.arriveSource));

const busLegs = (it) => it.legs.filter((l) => l.kind === 'bus');
const walkSec = (it) => it.legs.reduce((s, l) => s + (l.kind === 'walk' ? l.seconds || 0 : 0), 0);
const anyEst = (legs) => (legs.some((l) => EST.has(l.source)) ? 'estimated' : 'osrm');

// The option's total: arrival − leave (a walk: the walk itself). Its source is the arrival's.
function totalOf(it) {
  if (it.kind === 'walk') return durOf(walkSec(it), anyEst(it.legs));
  if (it.arriveAt == null || it.leaveAt == null) return null;
  return durOf((it.arriveAt - it.leaveAt) / 1000, it.arriveSource);
}

// A chosen time: the leave line is a clock.
const busClock = (leg) => (isAtTerminus(leg) ? '' : '~') + fmtClock(leg.departAt);
function clockTitle(it) {
  if (it.kind === 'walk') return { kind: 'walk', text: t('Με τα πόδια {dur}', { dur: dur(walkSec(it)) }) };
  const clock = fmtClock(it.leaveAt);
  return { kind: 'later', text: isAtTerminus(busLegs(it)[0]) ? t('Φύγε στις {clock}', { clock }) : t('Φύγε περίπου στις {clock}', { clock }) };
}

// The leave line, the card's title. Never with ~: a countdown only for 'later', which trip.js gives only from a live
// or scheduled bus.
function titleOf(it, now) {
  const s = leaveState(it, now);
  if (s.kind === 'later') return { kind: s.kind, text: t('Φύγε σε {when}', { when: etaWords(s.leaveInSec) }) };
  if (s.kind === 'now' || s.kind === 'run') return { kind: s.kind, text: t('Φύγε τώρα') };
  if (s.kind === 'walk') return { kind: s.kind, text: t('Με τα πόδια {dur}', { dur: dur(walkSec(it)) }) };
  return { kind: s.kind, text: t('Χωρίς δρομολόγιο τώρα') }; // none, missed
}

// The wait at the change; '' when it is not known.
const waitText = (it) => (it.transfer?.waitSec == null ? '' : t('Περίμενε περίπου {dur}', { dur: dur(it.transfer.waitSec) }));

// The flag of a bus departure: 'live' | 'scheduled' | 'estimated' | null (no bus now).
const flagOf = (leg) => (leg.departAt == null ? null : srcOf(leg.departSource));

// it: one itinerary of js/trip.js. Returns plain data; every time is { text, source }. when: the chosen time or null.
export function tripModel(it, now = Date.now(), dest = '', when = null) {
  const buses = busLegs(it);
  const title = when ? clockTitle(it) : titleOf(it, now);
  const total = totalOf(it);
  // the chip shows the arrival clock (it differs between options more than the total does; TEL-294, Kostas)
  const arrive = timeOf(it.arriveAt, it.arriveSource);
  const chip = { kind: it.kind, lines: buses.map((b) => String(b.lineCode)), total, arrive, eta: etaOf(it, now) };
  const first = buses[0] || null;
  const peek = { lines: chip.lines, flag: first ? flagOf(first) : null, text: dest === null ? t('προς τη θέση σου') : t('προς {dest}', { dest }) };

  // summary: «25′ συνολικά · 6′ περπάτημα · άφιξη 14:32 · 1 αλλαγή» (spoken); on screen the same parts as small tiles
  // (stats: a number over a short word); a part with no value is left out
  const parts = [];
  const stats = [];
  if (total) {
    parts.push(t('{dur} συνολικά', { dur: total.text }));
    stats.push({ key: 'total', icon: 'clock', value: total, label: t('σύνολο') });
  }
  const ws = walkSec(it);
  if (ws > 0 && it.kind !== 'walk') {
    const wsrc = anyEst(it.legs.filter((l) => l.kind === 'walk'));
    parts.push(t('{dur} περπάτημα', { dur: dur(ws) }));
    stats.push({ key: 'walk', icon: 'walk', value: { text: dur(ws), source: srcOf(wsrc) }, label: t('περπάτημα') });
  }
  if (arrive) {
    parts.push(srcOf(it.arriveSource) === 'estimated' ? t('άφιξη περίπου {clock}', { clock: fmtClock(it.arriveAt) }) : t('άφιξη {clock}', { clock: fmtClock(it.arriveAt) }));
    stats.push({ key: 'arrive', icon: 'pin', value: arrive, label: t('άφιξη') });
  }
  if (it.transfers === 1) {
    parts.push(t('1 αλλαγή'));
    stats.push({ key: 'change', icon: 'swap', value: { text: '1', source: null }, label: t('αλλαγή') });
  }
  const summary = { text: parts.join(' · '), estimated: !!it.estimated, stats };

  const steps = [];
  const notes = [];
  const note = (s) => { if (!notes.includes(s)) notes.push(s); };
  it.legs.forEach((leg, i) => {
    const prev = it.legs[i - 1], last = i === it.legs.length - 1;
    if (leg.kind === 'walk') {
      const time = timeOf(leg.startAt, 'estimated'); // walk times are always estimates
      const d = dur(leg.seconds);
      if (leg.from?.stopCode && leg.to?.stopCode) {
        steps.push({ kind: 'change', icon: 'swap', text: t('Αλλαγή: περπάτα {dur} ως τη στάση «{stop}»', { dur: d, stop: leg.to.name }), sub: [fmtDist(leg.meters), waitText(it)].filter(Boolean).join(' · '), time });
      } else if (leg.to?.stopCode) {
        steps.push({ kind: 'walk', icon: 'walk', text: t('Περπάτα {dur} ως τη στάση «{stop}»', { dur: d, stop: leg.to.name }), sub: fmtDist(leg.meters), time });
      } else if (!(last && it.kind !== 'walk' && (leg.meters ?? 0) < MIN_LAST_WALK_M)) {
        steps.push({ kind: 'walk', icon: 'walk', text: dest === null ? t('Περπάτα {dur} ως τη θέση σου', { dur: d }) : t('Περπάτα {dur} ως «{dest}»', { dur: d, dest }), sub: fmtDist(leg.meters), time });
      }
      return;
    }
    // bus leg; two bus legs in a row: the change is at the same stop
    if (prev?.kind === 'bus') {
      steps.push({ kind: 'change', icon: 'swap', text: t('Αλλαγή στη στάση «{stop}»', { stop: leg.board.displayName }), sub: waitText(it) || null, time: null });
    }
    const flag = flagOf(leg);
    const text = t('Γραμμή {line} προς {dest}', { line: leg.lineCode, dest: leg.routeName });
    if (flag === 'live' || flag === 'scheduled') {
      steps.push({ kind: 'bus', icon: 'bus', text, sub: null, time: timeOf(leg.departAt, leg.departSource), flag, tile: !when, leg });
    } else if (flag === 'estimated') {
      steps.push({ kind: 'bus', icon: 'bus', text, sub: null, time: timeOf(leg.departAt, 'estimated'), flag, leg });
      note(t('Η ώρα του δεύτερου λεωφορείου είναι εκτίμηση.'));
    } else {
      steps.push({ kind: 'bus', icon: 'bus', text, sub: t('Χωρίς δρομολόγιο τώρα'), time: null, flag: null, leg });
    }
    if (leg.orderEstimated) note(t('Η σειρά των στάσεων σε αυτή τη γραμμή δεν είναι βέβαιη. Οι ώρες είναι εκτίμηση.'));
    steps.push({ kind: 'ride', icon: 'route', text: t('Κατέβα στη στάση «{stop}»', { stop: leg.alight.displayName }),
      sub: tn(leg.nStops, '{n} στάση', '{n} στάσεις'), time: timeOf(leg.arriveAt, leg.arriveSource) });
  });
  steps.push({ kind: 'arrive', icon: 'pin', text: t('Άφιξη'), sub: null, time: timeOf(it.arriveAt, it.arriveSource) });
  if (it.liveError) note(t('Δεν φορτώθηκαν οι ώρες για αυτή τη στάση.'));
  return { id: it.id, title, chip, peek, summary, steps, notes, back: backModel(it.back) };
}

// The last bus back (js/trip-back.js, TEL-512): { gone, text, line, where }, null when there is nothing to say.
function backModel(b) {
  if (!b) return null;
  const clock = b.at == null ? null : (b.atTerminus ? '' : '~') + fmtClock(b.at);
  if (b.gone) return { gone: true, text: clock ? t('Δεν έχει λεωφορείο για πίσω. Το τελευταίο είναι στις {clock}.', { clock }) : t('Δεν έχει λεωφορείο για πίσω.'), line: null, where: null };
  return { gone: false, text: t('Τελευταίο για πίσω: {clock}', { clock }), line: String(b.lineCode), where: t('από «{stop}»', { stop: b.stopName }) };
}

// The options on screen, at most three. One without an arrival time is shown only when no option has one.
export function shownTrips(itineraries) {
  const its = itineraries || [];
  const timed = its.filter((x) => x.arriveAt != null);
  return (timed.length ? timed : its).slice(0, MAX_OPTS);
}

// No bus soon: null when the result does not say so, or when an option has a bus with a time. Otherwise { why, bus }:
// bus = null (no other today) or the next one as texts, and leaveAt, the time to plan for. A time at a stop where the
// bus does not start has «~», as with a chosen time.
export function nextBusModel(res, now = Date.now()) {
  if (!res || (res.reason !== 'no-bus-now' && !res.nextBus)) return null;
  if ((res.itineraries || []).some((x) => x.kind !== 'walk' && x.arriveAt != null)) return null;
  const n = res.nextBus;
  if (!n) return { why: t('Δεν έχει άλλο λεωφορείο σήμερα'), bus: null };
  const clock = (isAtTerminus(n) ? '' : '~') + fmtClock(n.at);
  const line = String(n.lineCode);
  const floor = (ms) => Math.floor(ms / STEP_MS) * STEP_MS;
  return {
    why: t('Δεν έχει λεωφορείο τώρα'),
    bus: {
      line, clock, title: t('Επόμενο στις {clock}', { clock: fmtClock(n.at) }),
      where: n.arriveAt == null ? t('από «{stop}»', { stop: n.boardName }) : t('από «{stop}» · φτάνεις περίπου {clock}', { stop: n.boardName, clock: fmtClock(n.arriveAt) }),
      leaveAt: Math.max(floor(now), floor(n.at - NEXT_EARLY_MS)),
    },
  };
}

// The model of the whole result: the option cards (≤ 3), in rank order (js/trip.js). The first is «Προτεινόμενο»
// when there is another to compare with, with the reasons why (TEL-451 topic 1, TEL-176).
const REASON = { live: N_('Live'), near: N_('είναι κοντά'), fastest: N_('φτάνει πρώτο'), 'least-walk': N_('λιγότερο περπάτημα') };
export function optionsModel(itineraries, now = Date.now(), dest = '', when = null) {
  const its = shownTrips(itineraries);
  const models = its.map((it) => ({ ...tripModel(it, now, dest, when), rec: false, reasons: [] }));
  if (its.length > 1 && when?.mode !== 'arrive' && its[0].kind === 'walk' && its.slice(1).every((x) => x.arriveAt == null || x.arriveAt >= its[0].arriveAt)) models[0].notes.push(t('Με τα πόδια φτάνεις πιο γρήγορα.'));
  if (its.length > 1) {
    models[0].rec = true;
    // arrive by: how much time is left, not who arrives first
    models[0].reasons = when?.mode === 'arrive' ? [t('έχεις {dur} περιθώριο', { dur: `${Math.floor((when.at - its[0].arriveAt) / 60000)}′` })]
      : reasonsOf(its).map((k) => t(REASON[k]));
  }
  return models;
}

// ---------------------------------------------------------------- the view

const skeleton = () => h('li', { class: 'atile atile-skel', 'aria-hidden': 'true' },
  h('div', { class: 'atile-badge' }, h('span', { class: 'skel skel-badge' })),
  h('div', { class: 'atile-body' }, h('span', { class: 'skel skel-line' }), h('span', { class: 'skel skel-line short' })),
  h('div', { class: 'atile-eta' }, h('span', { class: 'skel skel-num' })));

const SAY_SRC = () => ({ live: t('Ζωντανή ώρα'), scheduled: t('Ώρα από το πρόγραμμα'), estimated: t('Εκτίμηση') });
const TT_LEGEND = () => t('Ώρες από το πρόγραμμα του ΚΤΕΛ · ~ = περίπου, υπολογισμένη για αυτή τη στάση');
const estFlag = () => h('span', { class: 'tripv-est' }, t('ΕΚΤΙΜ.'));

// opts: { dest, timetable: Promise<the file of js/timetable.js | null>, lessWalk, onLessWalk(on), plan({ onUpdate, lessWalk, when, back }) → Promise<planTrips result>, rescue: { fromHere(point, opts), onBoard(bus, opts) } for js/guide.js, lineFor(code) → line | null, onBack(), onOtherDest() }
// No trip found: the title and the line under it say why (TEL-317), from planTrips' reason (js/trip.js). Greek keys.
const NO_TRIP = {
  'outside-from': [N_('Είσαι έξω από την πόλη'), N_('Τα αστικά λεωφορεία δεν περνούν από εκεί που είσαι.')],
  'outside-to': [N_('Ο προορισμός είναι έξω από την πόλη'), N_('Τα αστικά λεωφορεία δεν πάνε ως εκεί.')],
  'no-board-stops': [N_('Δεν υπάρχει στάση κοντά σου'), N_('Η πιο κοντινή στάση είναι πάνω από 1,5 χλμ μακριά.')],
  'no-alight-stops': [N_('Δεν υπάρχει στάση κοντά στον προορισμό'), N_('Η πιο κοντινή στάση είναι πάνω από 1,5 χλμ μακριά από εκεί.')],
};
NO_TRIP['no-bus'] = [N_('Δεν έχει λεωφορείο εκείνη την ώρα'), N_('Δοκίμασε άλλη ώρα ή άλλη μέρα.')];
NO_TRIP['no-service'] = [N_('Δεν έχει λεωφορείο'), N_('Κυκλοφορεί μόνο το Ερμού προς Νοσοκομείο Ρίου (06:30 · 14:10 · 22:10) και η επιστροφή (07:15 · 15:15 · 23:15).')];
NO_TRIP['too-late'] = [N_('Δεν προλαβαίνεις εκείνη την ώρα'), N_('Διάλεξε πιο αργή ώρα.')];
const NO_ROUTE = [N_('Δεν βρέθηκε διαδρομή με λεωφορείο'), N_('Δεν υπάρχει γραμμή, ούτε με μία αλλαγή, που να σε πάει εκεί.')];
// the same when the trip runs from the place to you (TEL-506): the two ends change places
const NO_TRIP_BACK = {
  'outside-from': [N_('Η αφετηρία είναι έξω από την πόλη'), N_('Τα αστικά λεωφορεία δεν περνούν από εκεί.')],
  'outside-to': [NO_TRIP['outside-from'][0], NO_TRIP['outside-to'][1]],
  'no-board-stops': [N_('Δεν υπάρχει στάση κοντά στην αφετηρία'), NO_TRIP['no-alight-stops'][1]],
  'no-alight-stops': NO_TRIP['no-board-stops'],
};
export const noTripText = (reason, back = false) => (back && NO_TRIP_BACK[reason]) || NO_TRIP[reason] || NO_ROUTE;

export function mountTrip(container, ctx, { dest = '', plan, rescue = null, lineFor = () => null, onBack, onOtherDest, timetable = null, lessWalk = false, onLessWalk } = {}) {
  const root = h('div', { class: 'tripv sheet-inset' });
  container.replaceChildren(root);

  let dead = false;
  let result = null; // the last good result of plan()
  let failed = false; // the last plan() failed and there is no good result
  let chosenId = null;
  let its = []; // the itineraries on screen (≤ 3)
  let tiles = []; // arrival tiles in the steps, ticked every second
  let retimed = ''; // the bus we already re-timed after it was missed (once per bus)
  let lastPlanAt = 0, seq = 0;
  let tickTimer = null, planTimer = null;
  let when = null; // a chosen time: { mode: 'leave' | 'arrive', at } (null: now, live)
  let picker = null; // the open panel that picks it (js/when.js)
  let tt = null; // the timetable; without one there is no time to choose
  // The first card comes from the timetable, before the stops answer (TEL-511). When they do, the first option opens, until
  // the user touches the sheet; a trip asked for anew (another time, ⇅, «Λιγότερο περπάτημα») starts over.
  let openFirst = true, mapMoved = false; // mapMoved: the user has the map elsewhere, so it is not fitted for that
  let guide = null; // step by step (js/guide.js): while it runs the chosen trip is frozen and plan() rests

  const lf = (code) => lineFor(String(code)) || { code: String(code) };
  const badge = (code) => lineBadge({ ...lf(code), code: String(code) });
  const round = (name, label, onclick) => h('button', { type: 'button', class: 'btn round g-circle', 'aria-label': label, title: label, onclick }, icon(name));

  // ---- header: back · leave line (the destination's row under it at low) · ✕ ----
  const title = h('h1', { class: 'tripv-title card-title tabular' }, t('Διαδρομή'));
  const peek = h('div', { class: 'tripv-peek', 'aria-hidden': 'true' });
  const head = h('header', { class: 'tripv-head' },
    h('div', { class: 'tripv-top card-head' },
      round('back', t('Πίσω'), () => (guide ? endGuide() : picker ? closePicker() : onBack?.())),
      h('div', { class: 'tripv-titles' }, title, peek, h('span', { class: 'tripv-peek-end', 'aria-hidden': 'true', 'data-peek-end': '' })), // low ends under it (js/sheet.js)
      round('close', t('Κλείσιμο'), () => ctx.navigate('#/'))));
  // the options: one card each, in rank order; the chosen one is open (its tiles and steps), the others are one row
  // that opens on a tap (TEL-176, Kostas 2026-12-15: cards as in Apple Maps, U25 changed for the trip)
  const cards = h('ol', { class: 'tripv-cards', 'aria-label': t('Επιλογές διαδρομής') });
  // «Λιγότερο περπάτημα» (TEL-174): on or off, above the cards as in Google Maps; a tap plans again with the walk first
  const less = h('button', { type: 'button', class: 'tripv-pill tripv-less', 'aria-pressed': String(!!lessWalk), onclick: () => {
    lessWalk = !lessWalk;
    less.setAttribute('aria-pressed', String(lessWalk));
    onLessWalk?.(lessWalk);
    chosenId = null; openFirst = true; // the new first option opens
    runPlan(true);
  } }, icon('walk'), h('span', {}, t('Λιγότερο περπάτημα')));
  // «Τώρα» (TEL-174, Kostas 2026-12-24, option A): opens the panel that picks a time; blue while a time is chosen
  const whenLbl = h('span', {}, whenText(null));
  const whenBtn = h('button', { type: 'button', class: 'tripv-pill tripv-whenbtn tabular', 'aria-pressed': 'false', hidden: true, onclick: () => openPicker() }, icon('clock'), whenLbl);
  // ⇅ (TEL-506): the same trip the other way, from the place to where you are. Only on this screen: it is not kept, and not
  // in the URL. The line under the pills says which way, only while it is turned round.
  let back = false;
  const swap = h('button', { type: 'button', class: 'tripv-pill tripv-swap', 'aria-pressed': 'false', 'aria-label': t('Αλλαγή κατεύθυνσης'), title: t('Αλλαγή κατεύθυνσης'), hidden: true, onclick: () => {
    back = !back;
    swap.setAttribute('aria-pressed', String(back));
    result = null; its = []; chosenId = null; fitted = false; openFirst = true;
    lastSayKey = '';
    runPlan(true);
  } }, icon('swap'));
  const backLine = h('p', { class: 'tripv-back', hidden: true }, h('span', { class: 'tripv-back-from' }, t('Από: {dest}', { dest })), h('span', { class: 'tripv-back-to' }, ` · ${t('Προς: τη θέση σου')}`)); // a long name gives way, never the end
  const tools = h('div', { class: 'tripv-tools' }, whenBtn, less, swap);
  const dayLine = h('p', { class: 'tripv-day tabular', hidden: true });
  const body = h('div', { class: 'tripv-main' });
  const status = h('p', { class: 'visually-hidden', role: 'status' });
  root.append(head, tools, backLine, dayLine, cards, body, status);

  let said = '', sayTimer = 0, lastSayKey = '', lastTitle = '';
  const say = (text) => {
    if (text === said) return;
    said = text;
    clearTimeout(sayTimer);
    sayTimer = setTimeout(() => { if (!dead) status.textContent = text; }, 150); // after the region is in the tree
  };

  // ---- the title grows towards up and, halfway, moves to its own row in a short blur (as the stop's name) ----
  const sheetEl = document.getElementById('sheet');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  // a long line shrinks down to 14 px at low and mid, and takes a second row at up (U4): it ends with the time
  function fitTitle() { if (!dead) fitCardName(title, head); }
  function setTitle(text) { title.textContent = text; fitTitle(); }
  document.fonts?.ready.then(fitTitle);
  // captured, so before the button's own handler: that one may ask for a new trip
  const TOUCH = ['pointerdown', 'wheel', 'keydown', 'click'];
  const onTouch = (e) => { if (sheetEl?.contains(e.target)) openFirst = false; else mapMoved = true; };
  for (const ev of TOUCH) document.addEventListener(ev, onTouch, { capture: true, passive: true });
  document.fonts?.addEventListener('loadingdone', fitTitle);
  const setUp = (on) => {
    if (head.classList.contains('is-up') === on) return;
    head.classList.toggle('is-up', on);
    if (!on) fitTitle();
    if (!reduceMotion.matches) title.animate([{ filter: 'blur(3px)' }, { filter: 'blur(0)' }], { duration: 180, easing: 'ease-out' });
  };
  const upRow = () => !!sheetEl && (sheetEl.dataset.state === 'full' || sheetEl.classList.contains('dragging'))
    && (parseFloat(sheetEl.style.getPropertyValue('--sheet-t')) || 0) > 1.5;
  // the observer only watches the state and the drag starting or ending; sheet.js says when --sheet-t crosses 1.5
  // (sheet:upper), so nothing runs on every frame of a drag (TEL-305)
  const tMO = new MutationObserver(() => setUp(upRow()));
  if (sheetEl) tMO.observe(sheetEl, { attributes: true, attributeFilter: ['class', 'data-state'] });
  const onUpper = () => setUp(upRow());
  sheetEl?.addEventListener('sheet:upper', onUpper);
  const onLeaveUp = () => setUp(false);
  sheetEl?.addEventListener('sheet:leave-full', onLeaveUp);
  // the sheet comes to rest at low or mid after it moved there: the trip fits the part of the map above it (U13).
  // Not when only its content changed height (same state), and never while it is up.
  // One exception: the first settle after the first fit. The card replaced the loading rows, mid got its real height,
  // and the fit made before it would leave the start of the trip under the sheet (TEL-178).
  let settledAt = sheetEl?.dataset.state || '';
  let firstSettle = true;
  const onSettleMap = () => {
    const st = sheetEl.dataset.state;
    const again = firstSettle && fitted;
    if (fitted) firstSettle = false;
    if (st === settledAt && !again) return;
    settledAt = st;
    if ((st === 'peek' || st === 'half') && ctx.map) try { fit(); } catch (err) { console.warn('[trip map]', err); }
  };
  sheetEl?.addEventListener('sheet:settle', onSettleMap);

  // ---- drawing ----
  // an estimate shows only on the option chips: grey, with the orange (*) mark (TEL-294). Tiles and steps look like any
  // other time, as in Google Maps (Kostas); a screen reader still hears where each step's time comes from.
  const isEst = (v) => v?.source === 'estimated';
  const mark = () => h('span', { class: 'tripv-mark', 'aria-hidden': 'true' }, '*');
  const timeEl = (tm, extra = '') => (tm ? h('span', { class: `tripv-time tabular${extra}` },
    h('span', { 'aria-hidden': 'true' }, tm.text), h('span', { class: 'visually-hidden' }, ` ${SAY_SRC()[tm.source] || ''}`)) : h('span', { class: 'tripv-time' }));
  // the option's spoken name
  const chipLabel = (n, eta, total) => (eta
    ? (isEst(eta) ? t('Επιλογή {n}: φτάνεις σε περίπου {dur}', { n, dur: eta.text }) : t('Επιλογή {n}: φτάνεις σε {dur}', { n, dur: eta.text }))
    : t('Επιλογή {n}: {dur} συνολικά', { n, dur: total ? total.text : '–' }));
  // and what the card shows next to it: the lines, live or from the timetable, «Προτεινόμενο»
  const chipMore = (x, first) => [
    ...(x.chip.kind === 'walk' ? [t('Με τα πόδια')] : x.chip.lines.map((l) => t('Γραμμή {code}', { code: l.code ?? l }))),
    first ? SAY_SRC()[flagOf(first)] : null, x.rec ? t('Προτεινόμενο') : null].filter(Boolean).map((s) => `, ${s}`).join('');
  let chipPills = []; // [{ pill, btn, it, n, total, more }]: the cards' minutes tick every second
  let counts = []; // [{ el, at }]: the open card's minutes to the bus, ticked every second

  function stepEl(s, now) {
    if (s.tile) {
      const leg = s.leg;
      const v = { live: leg.departSource === 'live', etaSec: (leg.departAt - leg.fetchedAt) / 1000, lineCode: leg.lineCode,
        routeCode: leg.routeCode, routeName: leg.routeName, vehicleCode: leg.vehicleCode };
      const el = arrivalTile(v, leg.fetchedAt, { compact: true, now, line: lf(leg.lineCode), stop: leg.board.code });
      tiles.push(el);
      return h('li', { class: 'tripv-step tripv-step-tile' }, h('span', { class: 'tripv-ico' }, icon('bus')), h('div', { class: 'tripv-body' }, el));
    }
    const text = h('span', { class: 'tripv-text' }, s.text); // a bus row says «Γραμμή 609 …» in words: no badge too
    return h('li', { class: `tripv-step tripv-step-${s.kind}` },
      h('span', { class: 'tripv-ico' }, icon(s.icon)),
      h('div', { class: 'tripv-body' }, text, s.sub ? h('span', { class: 'tripv-sub' }, s.sub) : null),
      h('span', { class: 'tripv-right' }, timeEl(s.time), s.flag ? peekFlag(s.flag) : null));
  }

  function peekFlag(f) {
    if (f === 'live') return h('span', { class: 'tripv-flag is-live' }, h('span', { class: 'atile-dot' }), t('LIVE'));
    if (f === 'scheduled') return h('span', { class: 'tripv-flag' }, t('ΠΡΟΓΡ.'));
    if (f === 'estimated') return estFlag();
    return null;
  }

  // The chosen itinerary changed: the first result, a tap on a chip, a new result (or the same bus re-timed).
  // The one place where the chosen trip is set and drawn, on the sheet and on the map (TEL-295).
  // tap: the user picked a chip, so the map fits the trip again.
  function choose(id, tap = false) {
    if (dead) return;
    const it = its.find((x) => x.id === id) || its[0] || null;
    chosenId = it ? it.id : null;
    draw();
    mapTrip(it, tap);
  }

  // ---- map: the chosen trip drawn (js/trip-map.js); the map moves only on the first draw, a chip tap and a sheet
  // that comes to rest at another height. Never on the 20 s refresh (Kostas, TEL-222). ----
  let mapKey = ''; // what is drawn: redrawn only when the trip or its walking geometry changes, not the times
  let fitPts = null, fitted = false;
  const tripKey = (it) => `${it.id}|` + it.legs.map((l) => (l.kind === 'bus'
    ? `b${l.routeCode}:${l.boardIndex}-${l.alightIndex}${l.orderEstimated ? '~' : ''}`
    : `w${l.geometry?.length || 0}`)).join(',');
  const fit = () => { if (fitPts?.length) ctx.map.fitTo(fitPts, { maxZoom: 16, settle: true }); };
  function mapTrip(it, tap) {
    if (!ctx.map) return; // #app.no-map: the list works on its own
    try {
      if (!it) { if (mapKey) { clearTrip(ctx.map); mapKey = ''; fitPts = null; } return; }
      const key = tripKey(it);
      if (key !== mapKey) { mapKey = key; fitPts = drawTrip(ctx.map, it, ctx.data).points; }
      if (tap || !fitted) { fitted = true; fit(); }
    } catch (err) { console.warn('[trip map]', err); }
  }

  // ---- step by step (TEL-499): the same card, one step at a time; back returns to the options ----
  // aboard: the rider took this route inside the bus (TEL-514), so it goes on from there
  function startGuide(it, aboard = null) {
    if (guide || dead) return;
    const had = cards.contains(document.activeElement); // «Ξεκίνα» is about to be hidden with the focus on it
    seq++; // a plan() on its way must not change the trip under your feet
    clearTimeout(planTimer);
    cards.hidden = true; body.hidden = true;
    tools.hidden = true; // the choice is made: draw() brings the two pills back with the options
    peek.replaceChildren(...it.legs.filter((l) => l.kind === 'bus').map((l) => badge(l.lineCode)), h('span', { class: 'tripv-peek-to' }, t('προς {dest}', { dest })));
    const target = (s) => (s.kind === 'wait' ? s.leg.board : s.kind === 'ride' ? s.leg.alight : s.kind === 'walk' ? s.leg.to : null);
    demoLate(it.legs.find((l) => l.kind === 'bus')?.routeCode);
    guide = mountGuide(root, structuredClone(it), {
      data: ctx.data, location: ctx.location, badge, dest, say, aboard,
      rescue: rescue && { fromHere: (p) => rescue.fromHere(p, { lessWalk }), onBoard: (b) => rescue.onBoard(b, { lessWalk }) },
      onSwitch: (other, on) => {
        guide?.destroy();
        guide = null;
        mapTrip(other, false); // the guide's first step moves the map itself
        startGuide(other, on);
      },
      setTitle: (x) => { if (title.textContent !== x) setTitle(x); },
      onStage: (s, fix) => {
        const to = target(s);
        if (!ctx.map) return;
        try {
          if (s.legIndex > 0) fadeDone(ctx.map, s.kind === 'wait' ? s.legIndex - 1 : s.legIndex, fix);
          if (to) ctx.map.fitTo([...(fix ? [{ lat: fix.lat, lng: fix.lng }] : s.kind === 'ride' ? [s.leg.board] : []), { lat: to.lat, lng: to.lng }], { maxZoom: 16, settle: true });
        } catch (err) { console.warn('[trip map]', err); }
      },
      onMove: (leg, fix) => { try { if (ctx.map) fadeDone(ctx.map, leg, fix); } catch (err) { console.warn('[trip map]', err); } },
      onEnd: () => ctx.navigate('#/'),
    });
    ctx.sheet?.snap('half');
    if (had) { title.tabIndex = -1; title.focus({ preventScroll: true }); }
  }
  function endGuide() {
    guide?.destroy();
    guide = null;
    lastTitle = ''; mapKey = ''; // drawn again whole, without the faded part
    if (ctx.map) try { clearTrip(ctx.map); } catch (err) { console.warn('[trip map]', err); }
    body.hidden = false;
    choose(chosenId, true);
    runPlan();
  }

  // ---- a chosen time (TEL-174) ----
  // mid is at most 60% of the screen (js/sheet.js) and the panel needs 395 px: on a shorter phone it opens at up, or its
  // button would be off the screen
  const shortScreen = () => innerHeight < 660;
  function openPicker() {
    if (picker || guide || dead || !tt) return;
    picker = whenPanel(tt, when, {
      onTitle: (x) => { setTitle(x); },
      onPick: planFor,
    });
    seq++; // an answer on its way must not draw under the panel
    clearTimeout(planTimer);
    tools.hidden = backLine.hidden = dayLine.hidden = cards.hidden = body.hidden = true;
    cards.replaceChildren(); body.replaceChildren(); // mid ends at the panel's button, not at a hidden row (js/sheet.js)
    setTitle(picker.title());
    body.before(picker.el);
    picker.place();
    ctx.sheet?.snap(shortScreen() ? 'full' : 'half');
    picker.el.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
  }
  function planFor(w) { // another time: a new plan from nothing
    when = w; result = null; its = []; chosenId = null; fitted = false; openFirst = true;
    closePicker(true);
  }
  function closePicker(changed = false) {
    if (picker && shortScreen()) ctx.sheet?.snap('half');
    picker?.el.remove();
    picker = null;
    body.hidden = false;
    lastTitle = lastSayKey = '';
    whenLbl.textContent = whenText(when);
    whenBtn.setAttribute('aria-pressed', String(!!when));
    draw();
    whenBtn.focus({ preventScroll: true });
    runPlan(changed || (!when && !result));
  }

  function stateBlock(ico, titleText, sub, btnText, onclick) {
    return h('div', { class: 'tripv-state', 'data-mid-end': '1' },
      icon(ico), h('p', { class: 'tripv-state-title' }, titleText),
      sub ? h('p', { class: 'tripv-state-sub' }, sub) : null,
      btnText ? h('button', { type: 'button', class: 'btn primary', onclick }, btnText) : null);
  }

  // the next bus: its line and clock, the stop and the arrival, and one button that plans for that time («Φύγε στις»)
  // small: under the walk, which keeps the only blue button
  function nextCard({ why, bus }, small = false) {
    const go = tt ? h('button', { type: 'button', class: small ? 'tripv-pill' : 'g-pill primary tripv-go', 'data-key': 'next', 'aria-label': t('Δες αυτή τη διαδρομή'), onclick: () => planFor({ mode: 'leave', at: bus.leaveAt }) },
      icon('clock'), h('span', {}, small ? t('Δες τη') : t('Δες αυτή τη διαδρομή'))) : null;
    return h('div', { class: `tripv-card tripv-next${small ? ' is-small' : ''}` },
      h('p', { class: 'tripv-what' }, why),
      h('div', { class: 'tripv-row' }, h('p', { class: 'tripv-main-msg' }, badge(bus.line), h('span', { class: 'tripv-count tabular' }, bus.clock)), small ? go : null),
      h('p', { class: 'tripv-sub-msg tabular' }, bus.where), small ? null : go);
  }

  // the open card's head: main (line + minutes to the bus, or the walk) and sub (chain, stop, arrival)
  function openHead(x, it, now) {
    const bus = it.legs.find((l) => l.kind === 'bus');
    const arrive = x.chip.arrive;
    if (x.chip.kind === 'walk' || !bus) {
      return [h('span', { class: 'tripv-main-msg' }, icon('walk'), h('span', { class: 'tripv-count tabular' }, x.chip.total?.text || '')),
        arrive ? h('span', { class: 'tripv-sub-msg' }, when ? t('φτάνεις περίπου {clock}', { clock: arrive.text }) : t('φτάνεις {clock}', { clock: arrive.text })) : null];
    }
    const flag = flagOf(bus);
    const cnt = h('span', { class: `tripv-count tabular${flag === 'live' ? ' is-live' : ''}` }, bus.departAt == null ? '–' : when ? busClock(bus) : countText(bus.departAt, now));
    if (bus.departAt != null && !when) counts.push({ el: cnt, at: bus.departAt });
    const chain = h('span', { class: 'tripv-chain', 'aria-hidden': 'true' }, ...it.legs.flatMap((l, j) => {
      if (l.kind === 'walk' && j === it.legs.length - 1 && (l.meters ?? 0) < MIN_LAST_WALK_M) return [];
      const el = l.kind === 'walk' ? h('span', { class: 'tripv-chain-w' }, icon('walk'), dur(l.seconds)) : badge(l.lineCode);
      return [j ? h('span', { class: 'tripv-sep' }, '›') : null, el];
    }).filter(Boolean));
    const where = arrive && when ? t('από «{stop}» · φτάνεις περίπου {clock}', { stop: bus.board.displayName, clock: arrive.text }) : arrive ? t('από «{stop}» · φτάνεις {clock}', { stop: bus.board.displayName, clock: arrive.text }) : t('από «{stop}»', { stop: bus.board.displayName });
    return [h('span', { class: 'tripv-main-msg' }, ...it.legs.filter((l) => l.kind === 'bus').map((l) => badge(l.lineCode)), cnt, peekFlag(flag)),
      h('span', { class: 'tripv-sub-msg' }, chain, h('span', {}, where))];
  }
  const countText = (at, now) => { const m = Math.floor((at - now) / 60000); return m < 1 ? t('τώρα') : `${m}′`; };

  function draw() {
    if (dead || picker) return;
    // not while it loads (no jump when it goes), and not for a trip that is only a walk
    const turning = !result && !failed && !swap.hidden; // ⇅ was just pressed: the pills stay where they are
    if (!turning) less.hidden = !its.length || (its.every((x) => x.kind === 'walk') && !lessWalk);
    if (!turning) whenBtn.hidden = !tt || (!when && !result && !failed);
    if (result || failed) swap.hidden = false;
    tools.hidden = less.hidden && whenBtn.hidden && swap.hidden;
    backLine.hidden = !back;
    dayLine.hidden = !when || !result?.service;
    if (!dayLine.hidden) dayLine.textContent = dayText(result.service);
    const now = Date.now();
    tiles = [];
    if (!result && !failed) { // loading: the header is there from the start, so low and mid do not jump
      setTitle(t('Διαδρομή'));
      peek.replaceChildren();
      cards.hidden = true;
      const list = h('ul', { class: 'tripv-skel' }, skeleton(), skeleton());
      list.children[1].dataset.midEnd = '0.33';
      body.replaceChildren(h('p', { class: 'tripv-wait' }, t('Ψάχνω διαδρομή…')), list);
      say(t('Ψάχνω διαδρομή…'));
      return;
    }
    if (!result || result.reason === 'no-data') { // offline or failed: no times at all
      const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
      const msg = offline ? t('Δεν υπάρχει σύνδεση με το διαδίκτυο.') : t('Η υπηρεσία πληροφόρησης δεν ανταποκρίνεται αυτή τη στιγμή.');
      setTitle(t('Διαδρομή'));
      peek.replaceChildren();
      cards.hidden = true;
      body.replaceChildren(stateBlock('alert', msg, offline ? t('Χωρίς σύνδεση δεν μπορώ να δω πότε περνάει το λεωφορείο.') : null, t('Δοκίμασε ξανά'), () => runPlan(true)));
      say(msg);
      return;
    }
    const next = when ? null : nextBusModel(result, now);
    if (next && !its.some((x) => x.arriveAt != null)) { // no bus soon and no walk: the next bus is the whole answer
      const had = body.contains(document.activeElement);
      setTitle(next.bus ? next.bus.title : t('Διαδρομή'));
      peek.replaceChildren(...(next.bus ? [badge(next.bus.line), h('span', { class: 'tripv-peek-to' }, back ? t('προς τη θέση σου') : t('προς {dest}', { dest }))] : []));
      cards.hidden = true;
      if (next.bus) body.replaceChildren(nextCard(next), h('p', { class: 'tripv-legend', 'data-mid-end': '1' }, TT_LEGEND()));
      else body.replaceChildren(stateBlock('route', next.why, null, ...(tt ? [t('Άλλαξε ώρα'), openPicker] : [t('Άλλος προορισμός'), () => onOtherDest?.()])));
      if (had) body.querySelector('button')?.focus({ preventScroll: true }); // drawn again every 20 s
      say(next.bus ? `${next.why}. ${next.bus.title}` : next.why);
      return;
    }
    if (!its.length) {
      setTitle(t('Διαδρομή'));
      peek.replaceChildren();
      cards.hidden = true;
      const [why, hint] = noTripText(result.reason, back);
      body.replaceChildren(stateBlock('route', t(why), t(hint), ...(when && /^(no-bus|no-service|too-late)$/.test(result.reason) ? [t('Άλλαξε ώρα'), openPicker] : [t('Άλλος προορισμός'), () => onOtherDest?.()])));
      say(t(why));
      return;
    }
    const models = optionsModel(its, now, back ? null : dest, when);
    const m = models.find((x) => x.id === chosenId) || models[0];

    setTitle(m.title.text);
    peek.replaceChildren(...[...(m.chip.kind === 'walk' ? [icon('walk')] : m.peek.lines.map(badge)), peekFlag(m.peek.flag), h('span', { class: 'tripv-peek-to' }, m.peek.text)].filter(Boolean));

    // cards: one per option; focus stays on the same card after a rebuild. The open card (TEL-178, Kostas 2026-12-22,
    // after the other-apps research): a main message (the line and a big «3′» to the bus) and a sub message (the trip
    // as a chain 🚶 › 601 › 🚶, the stop and the arrival). No stop count before you board. Under it one line names the
    // other options and sends the sheet up; the tiles and the steps follow, past mid.
    const focused = cards.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    chipPills = []; counts = [];
    let midSet = false;
    const lis = [];
    models.forEach((x, i) => {
      const on = x.id === m.id;
      const it = its[i];
      const first = it.legs.find((l) => l.kind === 'bus');
      const shown = when && x.chip.kind !== 'walk' ? x.chip.arrive : x.chip.eta || x.chip.total; // closed cards: in how many minutes you arrive (the total when no arrival)
      const pill = shown && !on ? h('span', { class: `tripv-tp tabular${isEst(shown) ? ' is-est' : ''}` }, shown.text) : null;
      const what = x.chip.kind === 'walk'
        ? [icon('walk'), h('span', { class: 'tripv-what' }, t('Με τα πόδια'))]
        : [...x.chip.lines.flatMap((c, j) => [j ? h('span', { class: 'tripv-sep', 'aria-hidden': 'true' }, '›') : null, badge(c)]), first ? peekFlag(flagOf(first)) : null];
      const kids = [x.rec ? h('span', { class: 'tripv-rec' }, h('span', { class: 'tripv-tag' }, t('Προτεινόμενο')),
        x.reasons.length ? h('span', { class: 'tripv-why' }, x.reasons.join(' · ')) : null) : null];
      if (on) kids.push(...openHead(x, it, now));
      else kids.push(h('span', { class: 'tripv-row' }, h('span', { class: 'tripv-lines' }, ...what.filter(Boolean)), pill));
      const more = chipMore(x, first);
      const btn = h('button', { type: 'button', class: 'tripv-card-head', 'aria-expanded': String(on), 'data-key': x.id,
        'aria-label': (when && x.chip.arrive ? t('Επιλογή {n}: φτάνεις περίπου {clock}', { n: i + 1, clock: x.chip.arrive.text }) : chipLabel(i + 1, x.chip.eta, x.chip.total)) + more, onclick: () => { if (!on) choose(x.id, true); } },
        ...kids.filter(Boolean));
      if (pill && x.chip.eta && !when) chipPills.push({ pill, btn, it, n: i + 1, total: x.chip.total, more });
      const backEl = on && x.back ? h('p', { class: `tripv-return tabular${x.back.gone ? ' is-gone' : ''}` }, icon(x.back.gone ? 'alert' : 'moon'),
        h('span', {}, h('span', { class: 'tripv-return-main' }, x.back.text, x.back.line ? [' ', badge(x.back.line)] : null), x.back.where ? h('span', { class: 'tripv-return-where' }, x.back.where) : null)) : null;
      lis.push(h('li', { class: `tripv-card${on ? ' is-open' : ''}${x.rec ? ' is-rec' : ''}` }, btn, backEl));
      if (!on) return;
      const go = !when && !back ? h('button', { type: 'button', class: 'g-pill primary tripv-go', 'data-key': 'go', onclick: () => startGuide(it) }, icon('route'), h('span', {}, t('Ξεκίνα'))) : null;
      if (go) lis.push(h('li', { class: 'tripv-go-li' }, go));
      // the other options, in one line: «ή 🚶 24′ · ή 601 22:16 ↑»; mid ends with it
      const seen = new Set(); // two options that read the same («ή 601 23:37») show once
      const others = models.map((y, j) => [y, its[j]]).filter(([y, yit]) => {
        if (y.id === x.id) return false;
        const b = yit.legs.find((l) => l.kind === 'bus');
        const k = y.chip.kind === 'walk' ? `w${y.chip.total?.text}` : `${y.chip.lines.map((l) => l.code ?? l).join('+')}@${b?.departAt != null ? fmtClock(b.departAt) : ''}`;
        if (seen.has(k)) return false;
        seen.add(k); return true;
      });
      if (others.length) {
        const hint = h('button', { type: 'button', class: 'tripv-hint', 'aria-label': t('Δες τις άλλες επιλογές'), onclick: () => ctx.sheet?.snap('full') },
          ...others.flatMap(([y, yit], j) => {
            const b = yit.legs.find((l) => l.kind === 'bus');
            const part = y.chip.kind === 'walk'
              ? h('span', { class: 'tripv-hint-o' }, t('ή'), ' ', icon('walk'), ' ', y.chip.total?.text || '')
              : h('span', { class: 'tripv-hint-o' }, t('ή'), ' ', ...y.chip.lines.map(badge), ' ', b?.departAt != null ? (when ? busClock(b) : fmtClock(b.departAt)) : (y.chip.total?.text || ''));
            return [j ? h('span', { class: 'tripv-sep', 'aria-hidden': 'true' }, '·') : null, part];
          }).filter(Boolean),
          h('span', { class: 'tripv-hint-up', 'aria-hidden': 'true' }, '↑'));
        hint.dataset.midEnd = '1'; midSet = true;
        lis.push(h('li', { class: 'tripv-hint-li' }, hint));
      } else if (next) { // only the walk: under it the next bus, or that there is none
        const el = next.bus ? nextCard(next, true) : h('p', { class: 'tripv-wait' }, next.why);
        el.dataset.midEnd = '1'; midSet = true;
        lis.push(h('li', { class: 'tripv-hint-li' }, el));
      } else {
        (go || backEl || btn).dataset.midEnd = '1'; midSet = true; // one option only: «Ξεκίνα» is whole at mid
      }
      // past mid: the tiles, the steps and the notes of the open option
      const det = [];
      if (x.summary.text) det.push(h('div', { class: 'tripv-sum tabular' }, ...[
        h('p', { class: 'visually-hidden' }, x.summary.text),
        h('div', { class: 'tripv-stats', 'aria-hidden': 'true' }, x.summary.stats.map((s) => h('div', { class: `tripv-stat tripv-stat-${s.key}` },
          icon(s.icon), h('span', { class: 'tripv-stat-n' }, s.value.text), h('span', { class: 'tripv-stat-l' }, s.label)))),
        x.summary.estimated ? estFlag() : null].filter((y) => y != null)));
      det.push(h('ol', { class: 'tripv-steps' }, x.steps.map((s) => stepEl(s, now))));
      if (x.notes.length) det.push(h('ul', { class: 'tripv-notes' }, x.notes.map((n) => h('li', {}, icon('info'), h('span', {}, n)))));
      lis.push(h('li', { class: 'tripv-detail' }, ...det));
    });
    cards.replaceChildren(...lis);
    // the open card is not the first: mid ends a third into the first card's row (it still shows the answer)
    if (!midSet) cards.firstElementChild?.firstElementChild?.setAttribute('data-mid-end', '1');
    if (focused) [...cards.querySelectorAll('[data-key]')].find((c) => c.dataset.key === focused)?.focus({ preventScroll: true });
    cards.hidden = false;
    if (when) body.replaceChildren(h('p', { class: 'tripv-legend' }, TT_LEGEND()));
    else body.replaceChildren(h('p', { class: 'tripv-legend' }, t('LIVE = το λεωφορείο φαίνεται τώρα · ΠΡΟΓΡ. = ώρα από το πρόγραμμα'), ' · ',
      h('span', { class: 'tripv-legend-mark' }, mark()), t('= εκτίμηση, μπορεί να διαφέρει')));
    lastTitle = m.title.text;
    // spoken when the option or the kind of leave line changes, not on every minute of the countdown
    const sayKey = `${m.title.kind}|${m.id}`;
    if (sayKey !== lastSayKey) { lastSayKey = sayKey; say(m.title.text); }
  }

  // ---- data ----
  function apply(res, mySeq, last = false) {
    if (dead || mySeq !== seq || !res) return;
    if (res.reason === 'no-data' && result && result.itineraries?.length) return; // keep the good result on screen
    result = res;
    failed = false;
    its = shownTrips(res.itineraries);
    retimed = '';
    // the chosen option stays, by its id; the first when it is gone, or when the first live answers are in
    const turn = openFirst && res.liveTotal > 0 && !!chosenId && its.length > 0 && its[0].id !== chosenId;
    choose(turn ? its[0].id : chosenId, turn && !mapMoved);
    if (last) openFirst = false;
  }
  async function runPlan(force = false) {
    if (dead || guide || picker || typeof plan !== 'function') return;
    if (when && !force) return; // a chosen time does not change by itself
    if (!force && Date.now() - lastPlanAt < PLAN_MS) { schedule(); return; }
    lastPlanAt = Date.now();
    schedule();
    const mySeq = ++seq;
    if (force && !result) { failed = false; draw(); }
    try {
      const got = (r, last) => apply(when ? r : demoTrip(r), mySeq, last);
      got(await plan({ onUpdate: (r) => got(r), lessWalk, when, back }), true);
    } catch (err) {
      if (dead || mySeq !== seq) return;
      if (err?.name !== 'AbortError') console.warn('[trip]', err);
      if (!result) { failed = true; draw(); } // a later failure keeps the good result
    }
  }

  // ---- clock: the countdown every second, from the times we already have ----
  function tick() {
    if (guide) { guide.tick(); return; }
    if (dead || when || picker || !its.length) return;
    const now = Date.now();
    const it = its.find((x) => x.id === chosenId);
    if (!it) return;
    const s = leaveState(it, now);
    const bus = it.legs.find((l) => l.kind === 'bus');
    const key = `${it.id}|${bus?.departAt}`;
    if (s.kind === 'missed' && retimed !== key) {
      retimed = key;
      const i = its.indexOf(it);
      its[i] = retime(it, now) || it;
      its = shownTrips(its); // its last bus is gone: the option goes too when another has a time
      choose(it.id);
      return;
    }
    const text = titleOf(it, now).text;
    if (text !== lastTitle) { lastTitle = text; setTitle(text); }
    for (const el of tiles) el.tick(now);
    for (const c of counts) { const tx = countText(c.at, now); if (c.el.textContent !== tx) c.el.textContent = tx; }
    for (const c of chipPills) { // the chips' minutes count down with the clock
      const eta = etaOf(c.it, now);
      if (eta && c.pill.textContent !== eta.text) { c.pill.textContent = eta.text; c.btn.setAttribute('aria-label', chipLabel(c.n, eta, c.total) + c.more); }
    }
  }
  // the next plan() 20 s after the last one, only while the page is visible
  function schedule() {
    clearTimeout(planTimer);
    planTimer = null;
    if (dead || guide || when || picker || document.visibilityState !== 'visible') return;
    planTimer = setTimeout(() => runPlan(), Math.max(0, lastPlanAt + PLAN_MS - Date.now()));
  }
  function onVisibility() {
    clearInterval(tickTimer); clearTimeout(planTimer);
    tickTimer = planTimer = null;
    if (document.visibilityState !== 'visible') return;
    tick();
    runPlan(); // at once only when 20 s have passed since the last call; else at that moment
    tickTimer = setInterval(tick, 1000);
  }

  draw();
  runPlan(true);
  Promise.resolve(timetable).then((x) => { if (dead || !daysFrom(x).length) return; tt = x; if (!guide) draw(); }, () => {});
  document.addEventListener('visibilitychange', onVisibility);
  onVisibility();

  return {
    destroy() {
      dead = true;
      guide?.destroy();
      clearInterval(tickTimer); clearTimeout(planTimer);
      clearTimeout(sayTimer);
      document.removeEventListener('visibilitychange', onVisibility);
      tMO.disconnect();
      for (const ev of TOUCH) document.removeEventListener(ev, onTouch, { capture: true });
      document.fonts?.removeEventListener('loadingdone', fitTitle);
      sheetEl?.removeEventListener('sheet:upper', onUpper);
      sheetEl?.removeEventListener('sheet:leave-full', onLeaveUp);
      sheetEl?.removeEventListener('sheet:settle', onSettleMap);
      try { if (ctx.map) clearTrip(ctx.map); } catch (err) { console.warn('[trip map]', err); }
      root.remove();
    },
  };
}
