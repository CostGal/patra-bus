// Terminus departures per app route, for «Φύγε στις» / «Φτάσε ως» (TEL-174).
//   node scripts/build-timetable.mjs      scripts/timetables/patras.json → web/data/timetable.json
// The source was read by hand from the operator's line pages (see its `source`, `fetchedAt`, `notes`). Nothing here asks
// the network. A trip whose variant matches no route of the app is left out: better no time than a wrong one.
import { readFile, writeFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const json = async (p) => JSON.parse(await readFile(new URL(p, root), 'utf8'));

// page (its line number) → origin of the table → [pattern on "route note", app route]; the first match wins, null = left out.
const ANY = /^/;
const LINE7_IN = [[/ΒΕΤΑ|BETA/, '70144'], [/ΜΠΕΓΟΥΛΑΚΙ/, '70242'], [/ΚΟΜΒΟΣ/, '7061']];
export const RULES = {
  101: { // also has every trip of pages 102 and 103
    101: [[/ΕΛΕΚΙΣΤΡΑ/, '1032'], [/Λ\/Χ/, '1026'], [/ΔΙΑΚΟΥ/, '1025'], [ANY, '1014']],
    104: [[/ΕΛΕΚΙΣΤΡΑ/, '1042'], [/ΔΙΑΚΟΥ/, '1041'], [ANY, '1043']],
  },
  111: { 111: [[ANY, '1111']] },
  201: { 201: [[/ΚΟΥΚΟΥΛΙ/, '2016'], [ANY, '2015']], 202: [[/ΚΟΥΚΟΥΛΙ/, '2022'], [ANY, '2021']] },
  301: { // also has every trip of page 302 (note ΛΕΥΚΑ); no route of the app starts at Λεύκα for the way back
    301: [[/ΛΕΥΚΑ/, '3019'], [/ΚΟΥΚΟΥΛΙ/, '3018'], [ANY, '3015']],
    303: [[/ΚΟΥΚΟΥΛΙ/, '3032'], [ANY, '3031']],
  },
  401: { 401: [[ANY, '4011']], 402: [[ANY, '4021']] },
  501: { 501: [[/ΜΟΝΟΔΕΝΔΡΙ/, '5011'], [ANY, '5014']], 503: [[/ΜΟΝΟΔΕΝΔΡΙ/, '5031'], [ANY, '5034']] },
  601: {
    601: [[/ΔΗΜ\/ΛΟΥ/, '60114'], [/ΑΓΙΟ ΒΑΣΙΛΕΙΟ/, '60113'], [/^605/, '60114'], [/^604/, '60112'], [ANY, '6011']],
    609: [[ANY, '6091']],
  },
  602: { 602: [[ANY, '6021']], 610: [[ANY, '6102']] },
  606: { 606: [[ANY, '6067']] }, // no route of the app for the way back
  608: { 608: [[ANY, '6081']], 609: [[ANY, '6093']] },
  702: { // pages 703 and 706 show the same table
    706: LINE7_IN,
    702: [[/ΒΕΤΑ|BETA/, '70145'], [/ΣΟΥΛΙ/, '7024']],
  },
  801: { // also has every trip of page 803
    801: [[/ΚΑΛΛΙΘΕΑ/, '8031'], [/ΠΡΟΦ/, '8012'], [/ΜΕΤΑΒΑΣΗ/, '8015'], [ANY, '8011']],
    804: [[/ΚΑΛΛΙΘΕΑ.*ΘΕΑ/, '8044'], [/ΚΑΛΛΙΘΕΑ/, '8045'], [/ΚΡΗΤΙΚΟΥ.*ΔΕΜΕΝΙΚΑ/, '8070'], [/ΚΡΗΤΙΚΟΥ/, '8071'],
      [/ΔΕΜΕΝΙΚΑ.*ΚΟΥΚΟΥΛΙ/, '8047'], [/ΕΠΙΣΤΡΟΦΗ/, '8043'], [ANY, '8041']],
  },
  901: { 901: [[ANY, '9011']], 902: [[ANY, '9021']] },
};
// The weekend table of line 7 has no codes, only the origin.
const ORIGIN = { 'ΕΡΜΟΥ': '702', 'ΣΑΡΑΒΑΛΙ': null };
// Weekday trips of 501 through Μονοδένδρι: the page lists them in a note under the table.
const MONODENDRI = {
  501: ['07:40', '08:30', '09:30', '11:30', '14:30', '15:30', '17:30', '20:00'],
  503: ['06:30', '08:40', '10:40', '11:40', '13:10', '17:10', '19:10'],
};
// Where a trip of these routes starts. routes.json has their inferred stop order backwards (confidence 0.25 and 0.49):
// the app turns the order round when the first stop is not this one (js/timetable.js), so a fixed routes.json needs no change here.
const START_NAME = { 2015: 'ΤΕΡΜΑ ΑΡΕΘΑ', 9011: "ΥΠΕΡΑΣΤΙΚΟ ΚΤΕΛ ΑΧΑ'Ι'ΑΣ" };

const up = (s) => (s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase();
export const minutes = (hhmm) => { const [a, b] = hhmm.split(':').map(Number); return a * 60 + b; };

export function build(src, routes, stopName) {
  const out = { weekday: {}, holiday: {}, saturday: {}, sunday: {} };
  const skipped = [];
  for (const line of src.lines) {
    const page = line.page.split('-')[0];
    const rules = RULES[page];
    if (!rules) continue;
    const has = (period) => line.timetables.some((x) => x.day === 'weekday' && x.period === period);
    for (const tb of line.timetables) {
      const keys = tb.day !== 'weekday' ? [tb.day]
        : tb.period === 'holiday' ? ['holiday']
          : has('holiday') || /no weekday table shown/.test(line.status || '') ? ['weekday'] : ['weekday', 'holiday'];
      for (const dir of tb.directions) {
        const code = dir.codes.find((c) => rules[c]) ?? ORIGIN[up(dir.from)];
        for (const d of dir.departures) {
          let text = up([d.route, d.note, d.rowNote].filter(Boolean).join(' '));
          if (tb.day === 'weekday' && page === '501' && MONODENDRI[code]?.includes(d.time)) text += ' ΜΟΝΟΔΕΝΔΡΙ';
          const route = code ? rules[code].find(([re]) => re.test(text))?.[1] : null;
          if (!route) { skipped.push(`${page} ${tb.day} ${dir.from} ${d.time} ${text}`); continue; }
          for (const k of keys) (out[k][route] ||= new Set()).add(minutes(d.time));
        }
      }
    }
  }
  const services = Object.fromEntries(Object.entries(out).map(([k, byRoute]) => [k, Object.fromEntries(
    Object.entries(byRoute).map(([r, set]) => [r, [...set].sort((a, b) => a - b)]))]));
  for (const byRoute of Object.values(services)) for (const r of Object.keys(byRoute)) if (!routes[r]) throw new Error(`unknown route ${r}`);
  const start = {};
  for (const [r, name] of Object.entries(START_NAME)) {
    start[r] = routes[r].stops.find((c) => stopName(c) === name);
    if (!start[r]) throw new Error(`start stop of ${r} not found`);
  }
  // 25/12 and 1/1: only these trips run (the operator's notice)
  const only = { 6011: ['06:30', '14:10', '22:10'].map(minutes), 6091: ['07:15', '15:15', '23:15'].map(minutes) };
  return {
    city: src.city, source: 'https://www.astikopatras.gr', fetchedAt: src.fetchedAt,
    // The operator gives no end date for either: 7/1 is the end of the school holidays, 15/6 the end of the school year.
    holiday: { from: '2026-12-24', to: '2027-01-07' }, validTo: '2027-06-15',
    special: {
      '2026-12-25': { use: 'none', only }, '2026-12-26': { use: 'sunday' }, '2026-12-31': { use: 'saturday', last: minutes('20:00') },
      '2027-01-01': { use: 'none', only }, '2027-01-02': { use: 'sunday' },
      // public holidays without a notice yet: taken as Sundays
      '2027-01-06': { use: 'sunday' }, '2027-03-15': { use: 'sunday' }, '2027-03-25': { use: 'sunday' }, '2027-05-01': { use: 'sunday' }, '2027-05-03': { use: 'sunday' },
    },
    start, services, skipped,
  };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const [src, routes, stops] = await Promise.all([json('scripts/timetables/patras.json'), json('web/data/routes.json'), json('web/data/stops.json')]);
  const names = new Map(stops.map((s) => [String(s.code), s.name]));
  const { skipped, ...doc } = build(src, routes.routes, (c) => names.get(c));
  await writeFile(new URL('web/data/timetable.json', root), `${JSON.stringify(doc)}\n`);
  for (const [k, v] of Object.entries(doc.services)) console.log(k, Object.keys(v).length, 'routes', Object.values(v).flat().length, 'departures');
  console.log(`left out: ${skipped.length}`);
  const n = {}; for (const s of skipped) { const k = s.replace(/\d\d:\d\d /, ''); n[k] = (n[k] || 0) + 1; }
  if (process.argv.includes('-v')) console.log(n);
}
