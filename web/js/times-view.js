// «Δρομολόγια» (TEL-450): the operator's whole timetable. #/times: every line, its day as a strip; #/times/601: one line's
// day, hour by hour, with the next departure on top. Patras only (loadTimetable). Times are departures from the FIRST
// stop and never live, and the screen says so. No live request, no storage. Styles: css/times.css.
import { h, icon, cardHead, lineBadge } from './ui.js';
import { t, tn, N_, etaWords, lang } from './i18n.js';
import { cityHash } from './route.js';
import { pickRow, dayText } from './when.js';
import { wallOf, addDays, serviceOf } from './timetable.js';
import { lineGroups, findLine, linesWithout, dayTabs, departures, nextOf, byHour, DAY_KINDS, NO_BACK, PARTIAL } from './line-times.js';

const pad = (n) => String(n).padStart(2, '0');
const clock = (min) => `${pad(Math.floor(min / 60))}:${pad(min % 60)}`; // midnight at the end of the day is 24:00
const DAY = { weekday: N_('Καθημερινή'), saturday: N_('Σάββατο'), sunday: N_('Κυριακή') };
const TICK_MS = 5000; // the clock is read this often; the screen is painted again only when the minute changes
const FROM = 285, TO = 1450; // the strip: 04:45 to just after midnight
const MARKS = { el: ['α', 'β', 'γ', 'δ'], en: ['a', 'b', 'c', 'd'] };
const mark = (v) => MARKS[lang()][v - 1] || '';

// Both screens: the header, the row of days and the clock. body(day, isToday, nowMin) → the elements under the row.
function mountDays(container, ctx, { title, tt, day, back, above = [], body, onDay }) {
  const head = cardHead({ title, closeLabel: t('Κλείσιμο'), onClose: () => ctx.navigate('#/'), ...(back ? { backLabel: t('Πίσω'), onBack: back } : {}) });
  const root = h('div', { class: 'tt sheet-inset' }, head.el);
  container.replaceChildren(root);
  const note = (text) => root.append(h('p', { class: 'state-msg' }, text));
  const now = Date.now();
  const { today, days } = tt ? dayTabs(tt, now) : { today: null, days: new Map() };
  if (!days.size) {
    note(tt ? t('Το πρόγραμμα που έχουμε δεν ισχύει πια. Περιμένουμε το καινούργιο.') : t('Δεν φορτώθηκε το πρόγραμμα. Έλεγξε τη σύνδεσή σου.'));
    return { destroy: () => head.destroy(), repaint() {} };
  }
  let kind = days.has(day) ? day : today;
  let shown = '';
  const dayLine = h('p', { class: 'tt-day' });
  const slot = h('div', { class: 'tt-body' });
  const paint = () => {
    const w = wallOf(Date.now());
    if (w.ymd !== days.get(today)) { ctx.navigate(location.hash); return; } // past midnight: another day, other tabs
    const ymd = days.get(kind), isToday = kind === today;
    const text = dayText({ ...serviceOf(tt, ymd), ymd });
    shown = `${w.min}`;
    dayLine.textContent = isToday ? t('Σήμερα, {day}', { day: text }) : text;
    slot.replaceChildren(...[body(ymd, isToday, w.min)].flat(Infinity).filter(Boolean));
  };
  const row = pickRow(t('Ημέρα'), DAY_KINDS.filter((k) => days.has(k)).map((k) => [k, t(DAY[k])]), kind, (v) => { kind = v; onDay(v === today ? null : v); paint(); });
  root.append(...above, row.bar, dayLine, slot);
  paint();
  const timer = setInterval(() => { if (`${wallOf(Date.now()).min}` !== shown) paint(); }, TICK_MS);
  return { repaint: paint, destroy() { clearInterval(timer); head.destroy(); } };
}
const withDay = (hash, day) => (day ? `${hash}?day=${day}` : hash);
// The day stays in the address, so Back and a reload keep it.
const keepDay = (hash, day) => { try { history.replaceState(history.state, '', cityHash(withDay(hash, day))); } catch { /* ignore */ } };
const sourceNote = (tt) => h('p', { class: 'tt-note' }, t('Οι ώρες είναι από την αφετηρία. Στη στάση σου το λεωφορείο περνά αργότερα.'), ' ',
  t('Πηγή: astikopatras.gr, {date}.', { date: tt.fetchedAt.split('-').map(Number).reverse().join('/') }));

// A line's day as small marks, one per departure; the ones that left are fainter. Decoration: the numbers are under it.
function strip(deps, nowMin) {
  const x = (min) => ((min - FROM) / (TO - FROM) * 1000).toFixed(1);
  const path = (list) => list.map((d) => `M${x(d.min)} 0V10`).join('');
  const el = h('span', { class: 'tt-strip', 'aria-hidden': 'true' });
  el.innerHTML = `<svg viewBox="0 0 1000 10" preserveAspectRatio="none"><path class="tt-gone" d="${path(deps.filter((d) => d.min < nowMin))}"/><path d="${path(deps.filter((d) => d.min >= nowMin))}"/></svg>`;
  return el;
}

// ---------------------------------------------------------------- #/times
export function mountTimes(container, ctx, { tt, day }) {
  const { data } = ctx;
  const line = (code) => data.lineByCode.get(code) || { code, displayName: code };
  let picked = day;
  return mountDays(container, ctx, { title: t('Όλα τα δρομολόγια'), tt, day,
    onDay: (d) => { picked = d; keepDay('#/times', d); },
    body: (ymd, isToday, nowMin) => {
      const all = lineGroups().map((g) => ({ g, deps: departures(tt, g.ways[0], ymd) }));
      const rows = [...all.filter((x) => x.deps.length), ...all.filter((x) => !x.deps.length)].map(({ g, deps }) => { // the lines that do not run that day go last
        const next = isToday ? nextOf(deps, nowMin) : null;
        return h('li', {}, h('a', { class: 'tt-row press', href: cityHash(withDay(`#/times/${g.code}`, picked)) },
          h('span', { class: 'tt-codes' }, g.ways.map((w) => lineBadge(line(w.code)))),
          h('span', { class: 'tt-main' },
            h('span', { class: 'tt-name' }, h('b', {}, line(g.code).displayName),
              next ? h('span', { class: 'tt-next tabular' }, t('επόμενο {clock}', { clock: clock(next.min) })) : null),
            deps.length ? [strip(deps, isToday ? nowMin : 0),
              h('span', { class: 'tt-ends tabular' }, h('span', {}, clock(deps[0].min)), h('span', {}, tn(deps.length, '{n} δρομολόγιο', '{n} δρομολόγια')), h('span', {}, clock(deps.at(-1).min)))]
              : h('span', { class: 'tt-ends' }, t('Κανένα δρομολόγιο αυτή τη μέρα')))));
      });
      const without = linesWithout(data);
      return [h('ul', { class: 'tt-list' }, rows),
        without.length ? h('p', { class: 'tt-note' }, t('Δεν έχουμε ώρες για τις γραμμές {lines}.', { lines: without.join(', ') })) : null, sourceNote(tt)];
    } });
}

// ---------------------------------------------------------------- #/times/{line}
export function mountLineTimes(container, ctx, { tt, code, day }) {
  const { data } = ctx;
  const { group, way: startWay } = findLine(code);
  let way = startWay, picked = day, view = null;
  const wayLine = () => data.lineByCode.get(group.ways[way].code);
  // where a trip starts: the file says it when the stored order of the route is the wrong way round (tt.start)
  const startOf = (route) => data.stopByCode.get(tt?.start?.[route] || data.routeByCode.get(route)?.stops[0]);
  const codes = group.ways.map((w) => w.code).join(' / ');
  const name = h('p', { class: 'tt-line' });
  const paintName = () => { name.textContent = wayLine()?.displayName || ''; };
  const above = [name];
  if (group.ways.length > 1) {
    const row = pickRow(t('Κατεύθυνση'), group.ways.map((w, i) => [i, w.code, t('από {stop}', { stop: startOf(w.routes[0])?.displayName || '' })]), way,
      (v) => { way = v; paintName(); keepDay(`#/times/${group.ways[v].code}`, picked); view.repaint(); });
    row.bar.classList.add('tt-ways');
    above.push(row.bar);
  }
  paintName();

  const hero = (label, big, side, { stop, sub } = {}) => {
    const kids = [h('span', { class: 'tt-hero-label' }, label), h('span', { class: 'tt-hero-row tabular' }, h('b', {}, big), side ? h('span', {}, side) : null),
      h('span', { class: 'tt-hero-sub' }, h('span', { class: 'tt-flag' }, t('ΠΡΟΓΡ.')), sub ? h('span', {}, sub) : null)];
    const el = stop ? h('a', { class: 'tt-hero press', href: cityHash(`#/stop/${encodeURIComponent(stop.code)}`) }, ...kids, icon('chevron')) : h('div', { class: 'tt-hero' }, ...kids);
    const l = wayLine();
    if (l?.color) { el.style.background = l.color; el.style.color = l.textColor || '#fff'; }
    return el;
  };
  const body = (ymd, isToday, nowMin) => {
    const deps = departures(tt, group.ways[way], ymd);
    const notes = [
      NO_BACK.has(group.code) ? h('p', { class: 'tt-note' }, t('Για την επιστροφή δεν έχουμε ώρες.')) : null,
      PARTIAL.has(group.code) ? h('p', { class: 'tt-note' }, t('Από αυτή τη γραμμή λείπουν μερικά δρομολόγια.')) : null,
    ];
    if (!deps.length) return [h('p', { class: 'state-msg' }, PARTIAL.has(group.code) ? t('Δεν έχουμε ώρες για αυτή τη μέρα.') : t('Κανένα δρομολόγιο αυτή τη μέρα')), notes, sourceNote(tt)];
    const next = isToday ? nextOf(deps, nowMin) : null;
    let top;
    if (next) {
      const stop = startOf(next.route), left = next.min - nowMin;
      top = hero(t('Επόμενο από {stop}', { stop: stop?.displayName || '' }), clock(next.min), left ? t('σε {when}', { when: etaWords(left * 60) }) : t('τώρα'),
        { stop, sub: t('Δες τη στάση για live') });
    } else if (isToday) {
      const first = departures(tt, group.ways[way], addDays(ymd, 1))[0];
      top = hero(t('Τελείωσαν για σήμερα. Τελευταίο ήταν'), clock(deps.at(-1).min), null, { sub: first ? t('Αύριο το πρώτο στις {clock}', { clock: clock(first.min) }) : null });
    } else top = hero(t('Πρώτο και τελευταίο'), `${clock(deps[0].min)} – ${clock(deps.at(-1).min)}`, null, { sub: tn(deps.length, '{n} δρομολόγιο', '{n} δρομολόγια') });

    const cell = (d) => {
      const cls = d === next ? 'tt-min is-next' : isToday && d.min < nowMin ? 'tt-min is-gone' : 'tt-min';
      const el = h('span', { class: cls }, h('span', { class: 'visually-hidden' }, `${pad(Math.floor(d.min / 60))}:`), pad(d.min % 60),
        d.v ? h('sup', {}, mark(d.v)) : null, d === next ? h('span', { class: 'visually-hidden' }, ` ${t('επόμενο')}`) : null, ' ');
      if (d === next && wayLine()?.color) { el.style.background = wayLine().color; el.style.color = wayLine().textColor || '#fff'; }
      return el;
    };
    const table = h('table', { class: 'tt-table tabular' }, h('caption', { class: 'visually-hidden' }, t('Ώρες αναχώρησης')),
      h('tbody', {}, byHour(deps).map(([hh, list]) => h('tr', { class: isToday && list.at(-1).min < nowMin ? 'is-gone' : null }, h('th', { scope: 'row' }, pad(hh)), h('td', {}, h('div', { class: 'tt-mins' }, list.map(cell)))))));
    // the letters: what is different about those trips, and where they start when it is not the usual stop
    const routes = [...new Map(deps.map((d) => [d.v, d.route]))].sort((a, b) => a[0] - b[0]);
    const usual = startOf(routes[0][1])?.code;
    const legend = routes.length < 2 ? null : h('ul', { class: 'tt-legend' }, routes.map(([v, r]) => {
      const from = startOf(r);
      return h('li', {}, h('b', {}, v ? mark(v) : t('χωρίς γράμμα')), ' ', data.routeByCode.get(r)?.displayName || r, v && from && from.code !== usual ? `, ${t('από {stop}', { stop: from.displayName })}` : '');
    }));
    return [top, table, legend, notes, sourceNote(tt)];
  };
  view = mountDays(container, ctx, { title: t('Γραμμή {code}', { code: codes }), tt, day, above, body,
    back: () => ctx.navigate(withDay('#/times', picked)),
    onDay: (d) => { picked = d; keepDay(`#/times/${group.ways[way].code}`, d); } });
  return view;
}
