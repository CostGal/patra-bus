// The stop that is never empty (TEL-513): with no arrivals to show (night, holiday, no connection, citybus.gr down), the
// stop card (js/arrivals-view.js) shows the next buses of the operator's timetable. Patras only: elsewhere there is no
// timetable and the card stays as it was. Loaded only when a stop has nothing to show. No live request, no storage.
import { h, lineBadge } from './ui.js';
import { t, N_ } from './i18n.js';
import { loadTimetable } from './data.js';
import { nextAtStop, serviceOf, wallOf } from './timetable.js';
import { dayText, SERVICE } from './when.js';

const TODAY = { holiday: N_('Σήμερα εορταστικά δρομολόγια'), saturday: N_('Σήμερα δρομολόγια Σαββάτου'), sunday: N_('Σήμερα δρομολόγια Κυριακής'), none: N_('Σήμερα σχεδόν κανένα λεωφορείο') };
const pad = (n) => String(n).padStart(2, '0');

// → (now, quiet) => null | { title, els, say, key }. quiet: citybus.gr has just answered that nothing is coming; only
// then, and with the times of every line of the stop, does the card say that today is over.
export async function nextBusFor(data, code) {
  const tt = await loadTimetable();
  return (now, quiet) => {
    const next = nextAtStop(data, tt, code, now);
    if (!next) return null;
    const { ymd } = wallOf(now);
    const today = serviceOf(tt, ymd);
    // with nothing left today, only a day that hardly had any bus still needs saying
    const special = today.natural || (next.inDays > 0 && today.use !== 'none') ? '' : t(TODAY[today.use]);
    const service = { ...serviceOf(tt, next.ymd), ymd: next.ymd };
    const extra = service.natural ? '' : ` · ${t(SERVICE[service.use])}`;
    const head = next.inDays === 0 ? t('Επόμενα με το πρόγραμμα')
      : next.inDays === 1 ? t('Αύριο με το πρόγραμμα') + extra : t('{day}, με το πρόγραμμα', { day: dayText(service) });
    const title = quiet && next.inDays > 0 && !next.missing.length ? t('Για σήμερα τέλος') : t('Καμία άφιξη αυτή τη στιγμή');
    const missing = next.missing.length ? t('Μπορεί να λείπουν ώρες: {lines}', { lines: next.missing.join(', ') }) : '';
    const rows = next.buses.map((b) => {
      const clock = `${pad(Math.floor(b.min / 60))}:${pad(b.min % 60)}`;
      const dest = data.routeByCode.get(b.routeCode)?.displayName || '';
      return { b, clock, dest, text: b.exact ? clock : t('περίπου {clock}', { clock }) };
    });
    const at = ({ text, clock }) => { // the clock stands out, «περίπου» stays quiet
      const [before, after] = text.split(clock);
      return h('span', { class: 'stopv-next-at tabular' }, before, h('b', {}, clock), after);
    };
    return {
      title,
      key: JSON.stringify([head, special, rows.map((r) => [r.b.lineCode, r.text])]),
      say: [special, head, ...rows.map((r) => `${r.b.lineCode} ${r.dest} ${r.text}`)].filter(Boolean).join('. '),
      els: [
        special && h('p', { class: 'stopv-state-sub' }, special),
        h('p', { class: 'stopv-next-head' }, head),
        h('ul', { class: 'stopv-next' }, rows.map((r) => h('li', {}, lineBadge(data.lineByCode.get(r.b.lineCode) || { code: r.b.lineCode }), h('span', { class: 'stopv-next-dest' }, r.dest), at(r)))),
        missing && h('p', { class: 'stopv-state-sub' }, missing),
      ].filter(Boolean),
    };
  };
}
