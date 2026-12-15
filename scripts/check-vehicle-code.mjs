// TEL-485: does the same bus keep the same `vehicleCode` from stop to stop of one route, and does the code leave a
// stop once the bus has passed it? Run it again before building on `vehicleCode` (TEL-449), or when citybus.gr
// changes the code's format.
// Asks only /stops/live/{code}, each stop at most once every 20 s (CLAUDE.md: never faster than 15 s per stop).
// Same token scrape as record-fixtures.mjs; the token is never printed or written. Keeps only: time, city, stop,
// line, vehicleCode, live/scheduled, minutes. Codes stay strings.
// Usage: node scripts/check-vehicle-code.mjs [--minutes=30] [--only=patra|corfu] [--out=vehicle-code.csv]
// Run in service hours. Ctrl+C stops early and still prints the summary.
import { writeFile, appendFile } from 'node:fs/promises';
import { CITIES, apiBase } from '../web/js/cities.js';
import { isLive } from '../web/js/arrivals.js';

// Stops in route order. Patras route 6011 (line 601, ΕΡΜΟΥ - ΠΑΝΕΠΙΣΤΗΜΙΟΥ): 265 is the 2nd stop after the
// terminus, so its departures should turn from scheduled to live. Corfu route 19 (line 07, ΣΑΡΟΚΟ (ΠΟΛΗ) - ΥΨΟΣ).
const WATCH = [
  { city: 'patra', line: '601', stops: ['265', '289', '316'] },
  { city: 'corfu', line: '07', stops: ['402', '405'] },
];
const EVERY_MS = 20_000;

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const minutes = Number(arg('minutes') ?? 30);
const only = arg('only');
const out = arg('out') ?? `vehicle-code-${new Date().toISOString().slice(0, 10)}.csv`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clock = () => new Date().toLocaleTimeString('el-GR', { timeZone: 'Europe/Athens', hour12: false });

const tokens = new Map(); // city id -> token, memory only
async function token(cityId, fresh = false) {
  if (!fresh && tokens.has(cityId)) return tokens.get(cityId);
  const html = await (await fetch(CITIES[cityId].page, { headers: { 'User-Agent': 'Mozilla/5.0' } })).text();
  const m = html.match(/const token = '([^']+)'/);
  if (!m) throw new Error(`token not found for ${cityId}`);
  tokens.set(cityId, m[1]);
  return m[1];
}

async function getLive(cityId, code) {
  const c = CITIES[cityId];
  const url = `${apiBase(c)}/stops/live/${encodeURIComponent(code)}`;
  const ask = async (t, referer) =>
    fetch(url, { headers: { Authorization: `Bearer ${t}`, ...(referer ? { Referer: new URL('/', c.page).href } : {}) } });
  let res = await ask(await token(cityId));
  if (res.status === 401 || res.status === 403) res = await ask(await token(cityId), true);
  if (res.status === 401 || res.status === 403) res = await ask(await token(cityId, true), true); // token renewed
  if (res.status === 404) return []; // no departures right now
  if (!res.ok) throw new Error(`${cityId} ${code}: HTTP ${res.status}`);
  const text = await res.text();
  return text.trim() ? JSON.parse(text).vehicles ?? [] : [];
}

const rows = [];
const plan = WATCH.filter((w) => !only || w.city === only).flatMap((w) => w.stops.map((stop) => ({ city: w.city, stop })));
await writeFile(out, 'time,city,stop,line,vehicleCode,kind,mins\n');
console.log(`${plan.length} stops, every ${EVERY_MS / 1000} s, for ${minutes} min -> ${out}`);

let stop = false;
process.on('SIGINT', () => { stop = true; });
const end = Date.now() + minutes * 60_000;
while (!stop && Date.now() < end) {
  const cycle = Date.now();
  let n = 0;
  for (const { city, stop: code } of plan) {
    if (stop) break;
    try {
      const time = clock();
      for (const v of await getLive(city, code)) {
        const r = { time, city, stop: code, line: String(v.lineCode ?? ''), vehicleCode: String(v.vehicleCode ?? ''),
          kind: isLive(v) ? 'live' : 'scheduled', mins: Number(v.departureMins) || 0 };
        rows.push(r);
        n++;
        await appendFile(out, `${r.time},${r.city},${r.stop},${r.line},${r.vehicleCode},${r.kind},${r.mins}\n`);
      }
    } catch (e) {
      console.warn(`${clock()} ${city} ${code}: ${e.message}`);
    }
    await sleep(1000); // spread the stops over the cycle
  }
  console.log(`${clock()} ${n} rows`);
  const wait = cycle + EVERY_MS - Date.now();
  if (wait > 0 && !stop) await sleep(wait);
}

// Summary: every vehicleCode seen at 2 or more stops, with where and when it was seen and as what.
const byCode = new Map();
for (const r of rows) {
  if (!r.vehicleCode) continue;
  const k = `${r.city} ${r.vehicleCode}`;
  if (!byCode.has(k)) byCode.set(k, []);
  byCode.get(k).push(r);
}
const noCode = rows.filter((r) => !r.vehicleCode);
console.log(`\nSUMMARY: ${rows.length} rows, ${byCode.size} codes, ${noCode.length} rows without a code`);
for (const kind of ['live', 'scheduled']) {
  console.log(`  ${kind}: ${rows.filter((r) => r.kind === kind).length} rows, ${rows.filter((r) => r.kind === kind && !r.vehicleCode).length} without a code`);
}
for (const w of WATCH.filter((x) => !only || x.city === only)) {
  console.log(`\n${w.city} line ${w.line}, stops ${w.stops.join(' -> ')}`);
  for (const [k, rs] of byCode) {
    if (!k.startsWith(w.city + ' ') || !rs.some((r) => r.line === w.line)) continue;
    const parts = w.stops.map((s) => {
      const at = rs.filter((r) => r.stop === s);
      if (!at.length) return `${s}: -`;
      const kinds = [...new Set(at.map((r) => r.kind[0].toUpperCase()))].join('');
      return `${s}: ${at[0].time}-${at.at(-1).time} ${at[0].mins}->${at.at(-1).mins}m ${kinds}`;
    });
    const seen = w.stops.filter((s) => rs.some((r) => r.stop === s)).length;
    console.log(`  ${seen}/${w.stops.length} ${rs[0].vehicleCode}  ${parts.join('  |  ')}`);
  }
}
console.log('\n(S = scheduled, L = live; "a->b m" = minutes at first and last sighting)');
