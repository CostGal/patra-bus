// TEL-515: how often does a trip that should have left its terminus give no signal, and how often would it be wrong to
// say so? Run it before building the «Δεν δίνει σήμα» mark, on working days with the normal timetable.
// A scheduled row's vehicleCode holds the departure time from the terminus (docs/UPSTREAM-API.md, vehicleCode). At N
// minutes after it, a trip still shown as scheduled at a later stop would get the mark. Then we see what happened:
//   wrong  = the same trip gave a signal later, or an unmatched live bus of the same route came about when it was due
//   right  = neither, until 10 minutes after it was due
// It cannot tell a broken GPS from a bus that never ran: both are «no signal», never «it is not coming».
// Asks our own worker (15 s cache per stop), each stop once a minute. Codes stay strings; nothing about users is read.
// Usage: node scripts/check-no-signal.mjs [--minutes=9] [--out=no-signal.csv]   polls and adds to the file
//        node scripts/check-no-signal.mjs --report [--out=no-signal.csv]        only counts what the file has
// Run it again and again on the same file: a trip is counted only if its stop was watched without a gap over 5 minutes.
import { appendFile, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const API = 'https://api.projectcodehq.com/api/patra/live/';
// Together they see 37 of the 80 Patras routes, each 10 to 30 minutes after its terminus.
const STOPS = ['418', '322', '571', '505', '980'];
const EVERY_MS = 60_000;
const MIN = 60_000;
export const THRESHOLDS = [3, 5, 8, 10]; // minutes after the departure
const AFTER_DUE = 10 * MIN; // how long after the due time we still look for the bus
const MAX_GAP = 5 * MIN;

// Athens wall time -> ms. Hours past 24 roll into the next day.
export function athensMs(yyyymmdd, h, m) {
  const utc = Date.UTC(+yyyymmdd.slice(0, 4), +yyyymmdd.slice(4, 6) - 1, +yyyymmdd.slice(6, 8), h, m);
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Athens', hourCycle: 'h23',
    year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' })
    .formatToParts(utc).map((x) => [x.type, +x.value]));
  return utc - (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - utc);
}

// Trip form `YYYYMMDD_route_mask_HH_MM` -> departure from the terminus in ms; null for the number form.
export function departureOf(code) {
  const m = /^(\d{8})_.+_[01]{7}_(\d\d)_(\d\d)$/.exec(code ?? '');
  return m ? athensMs(m[1], +m[2], +m[3]) : null;
}

// polls: [{ t, stop, vehicles: [{ line, route, code, live, etaSec }] }], in any order, an empty list when nothing is due.
// Returns one row per trip × stop × threshold: { line, code, stop, after, result, signalMin }, result one of
// live (never scheduled again after that moment), right, wrong, unfinished.
export function judge(polls, thresholds = THRESHOLDS) {
  const byStop = new Map();
  for (const p of [...polls].sort((a, b) => a.t - b.t)) {
    if (!byStop.has(p.stop)) byStop.set(p.stop, []);
    byStop.get(p.stop).push(p);
  }
  const liveAt = new Map(); // trip code -> times it was live, at any stop
  for (const p of polls) for (const v of p.vehicles) {
    if (v.live && v.code) liveAt.set(v.code, [...(liveAt.get(v.code) ?? []), p.t]);
  }
  const out = [];
  for (const [stop, ps] of byStop) {
    const trips = new Map();
    for (const p of ps) for (const v of p.vehicles) if (departureOf(v.code) != null && !trips.has(v.code)) trips.set(v.code, v);
    for (const [code, trip] of trips) {
      for (const after of thresholds) {
        const from = departureOf(code) + after * MIN;
        if (!ps.some((p) => p.t >= from && p.t < from + 2 * MIN)) continue; // not watched at that moment
        // The mark would show at the first answer from then on that lists the trip as scheduled. Not listed at all
        // from then on (already due here): the mark could not show, so the trip is not counted.
        const row = { line: trip.line, code, stop, after, signalMin: null };
        const seen = ps.filter((p) => p.t >= from).map((p) => ({ t: p.t, v: p.vehicles.find((x) => x.code === code) }))
          .filter((x) => x.v);
        if (!seen.length) continue;
        const at = seen.find((x) => !x.v.live);
        if (!at) { out.push({ ...row, result: 'live' }); continue; }
        const due = at.t + at.v.etaSec * 1000;
        const signals = (liveAt.get(code) ?? []).filter((t) => t > at.t);
        for (const p of ps) {
          if (p.t < at.t || p.t > due + AFTER_DUE) continue;
          const other = p.vehicles.some((x) => x.live && x.route === trip.route && departureOf(x.code) == null
            && Math.abs(p.t + x.etaSec * 1000 - due) <= AFTER_DUE);
          if (other) { signals.push(p.t); break; }
        }
        if (signals.length) {
          out.push({ ...row, result: 'wrong', signalMin: Math.round((Math.min(...signals) - at.t) / MIN) });
          continue;
        }
        // «right» needs the stop watched all the way
        const watched = ps.filter((p) => p.t >= at.t && p.t <= due + AFTER_DUE).map((p) => p.t).concat(due + AFTER_DUE);
        const whole = watched.every((t, i) => i === 0 || t - watched[i - 1] <= MAX_GAP);
        out.push({ ...row, result: whole ? 'right' : 'unfinished' });
      }
    }
  }
  return out;
}

export function summary(rows, thresholds = THRESHOLDS) {
  return thresholds.map((after) => {
    const r = rows.filter((x) => x.after === after);
    const n = (k) => r.filter((x) => x.result === k).length;
    const waits = r.filter((x) => x.result === 'wrong').map((x) => x.signalMin).sort((a, b) => a - b);
    const trips = r.length - n('unfinished');
    const marked = n('right') + n('wrong');
    return { after, trips, marked, right: n('right'), wrong: n('wrong'), unfinished: n('unfinished'),
      markedShare: trips ? marked / trips : null, rightShare: marked ? n('right') / marked : null,
      medianSignalMin: waits.length ? waits[Math.floor(waits.length / 2)] : null };
  });
}

// CSV: one line per vehicle, and a line with only time and stop for an empty answer, so gaps can be told apart.
export const HEAD = 'ms,stop,line,route,code,live,etaSec\n';
export const toCsv = (p) => (p.vehicles.length ? p.vehicles : [null])
  .map((v) => `${p.t},${p.stop},${v ? [v.line, v.route, v.code ?? '', v.live ? 1 : 0, v.etaSec].join(',') : ',,,,'}\n`).join('');
export function fromCsv(text) {
  const polls = new Map();
  for (const l of text.split('\n')) {
    if (!/^\d/.test(l)) continue;
    const [ms, stop, line, route, code, live, eta] = l.split(',');
    const k = `${ms} ${stop}`;
    if (!polls.has(k)) polls.set(k, { t: +ms, stop, vehicles: [] });
    if (route) polls.get(k).vehicles.push({ line, route, code: code || null, live: live === '1', etaSec: +eta });
  }
  return [...polls.values()];
}

async function poll(stop) {
  const res = await fetch(API + stop, { signal: AbortSignal.timeout(15_000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const j = await res.json();
  return { t: j.fetchedAt, stop, vehicles: j.vehicles.map((v) => ({ line: String(v.lineCode), route: String(v.routeCode),
    code: v.vehicleCode, live: !!v.live, etaSec: v.etaSec })) };
}

async function main() {
  const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const out = arg('out') ?? 'no-signal.csv';
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  if (!process.argv.includes('--report')) {
    const end = Date.now() + Number(arg('minutes') ?? 9) * MIN;
    await appendFile(out, HEAD);
    let ok = 0;
    let failed = 0;
    while (Date.now() < end) {
      const cycle = Date.now();
      for (const stop of STOPS) {
        try { await appendFile(out, toCsv(await poll(stop))); ok++; } catch (e) { failed++; console.warn(`${stop}: ${e.message}`); }
        await sleep(1000); // spread the stops
      }
      await sleep(Math.max(0, Math.min(cycle + EVERY_MS, end) - Date.now()));
    }
    console.log(`${ok} answers, ${failed} failed -> ${out}`);
  }
  const rows = judge(fromCsv(await readFile(out, 'utf8')));
  console.table(summary(rows));
  const at = 5;
  for (const line of [...new Set(rows.map((r) => r.line))].sort()) {
    const [s] = summary(rows.filter((r) => r.line === line), [at]);
    console.log(`line ${line}, ${at} min: ${s.trips} trips, ${s.marked} marked, ${s.right} right, ${s.wrong} wrong`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
