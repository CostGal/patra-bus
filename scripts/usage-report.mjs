// Weekly usage report (TEL-466). Run by .github/workflows/usage-report.yml every Sunday afternoon, or by hand.
// Reads the anonymous counters from the worker's GET /api/admin/counts (the same answer the /stats page draws) and
// posts one message to a PRIVATE Slack channel that only Kostas, Amarildo and Fanis are in (CLAUDE.md rule 4). Claude reads
// the numbers there when one of them asks; it never holds STATS_TOKEN.
// The repository is public, so its Actions logs are public: this script NEVER prints a number, the message or the
// answer body. It prints only «sent», «skipped» or an error status.
// Env: STATS_TOKEN (same value as the worker secret), SLACK_USAGE_WEBHOOK (incoming webhook of the private channel),
//      STATS_API (optional, default https://api.projectcodehq.com).
// Usage: node scripts/usage-report.mjs [--scheduled] [--state=<file>]
//   --scheduled: post at most once per Athens week (the state file keeps the Monday of the last week posted).
import { readFile, writeFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { CITIES } from '../web/js/cities.js';

const TZ = 'Europe/Athens';
export const WEEKS = 8;

export const athensDate = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(d));

// 'YYYY-MM-DD' moved by k calendar days (on the date itself, so clock changes never skip or repeat a day).
export const shiftDay = (day, k) => {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + k);
  return d.toISOString().slice(0, 10);
};

// The Monday of the Athens week that holds `day`.
export const mondayOf = (day) => shiftDay(day, -((new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7));

// The answer's series of one metric and city as { day -> n }.
function byDay(data, metric, city) {
  const t = data.totals.find((x) => x.metric === metric && x.city === city);
  const out = {};
  if (t) data.days60.forEach((d, i) => { out[d] = t.series[i] || 0; });
  return out;
}

const sumDays = (m, from, to) => Object.entries(m).reduce((a, [d, n]) => (d >= from && d <= to ? a + n : a), 0);

// TEL-467: the first day of the answer with `metric` in any city, or null. Same rule as «Came back» on /stats
// (`since`): before that day there is no data, so a week is counted only from it, and a week before it has none.
export function firstDay(data, metric) {
  const i = data.days60.findIndex((_, k) => data.totals.some((t) => t.metric === metric && (t.series[k] || 0) > 0));
  return i < 0 ? null : data.days60[i];
}

// The numbers of one city: the last WEEKS Athens weeks (oldest first; the current one is still running), and the
// month so far. A week that starts before the 60 days of the answer is marked `partial`.
// The day the report ends on: today, except a scheduled run that GitHub started late, on Monday (Athens): then the
// week that just ended (yesterday, Sunday), not the new week's first hours.
export const reportDay = (today, scheduled) =>
  scheduled && new Date(`${today}T00:00:00Z`).getUTCDay() === 1 ? shiftDay(today, -1) : today;

export function cityReport(data, city, today = data.today) {
  const monday = mondayOf(today);
  const m = Object.fromEntries(['active_week', 'returned_week', 'new_device', 'install', 'active_month'].map((k) => [k, byDay(data, k, city)]));
  const since = firstDay(data, 'returned_week');
  const weeks = [];
  for (let w = WEEKS - 1; w >= 0; w--) {
    const from = shiftDay(monday, -7 * w);
    const to = shiftDay(from, 6);
    weeks.push({
      from,
      partial: from < data.days60[0],
      current: w === 0,
      active: sumDays(m.active_week, from, to),
      newDev: sumDays(m.new_device, from, to),
      install: sumDays(m.install, from, to),
      // returned_week / active_week of the week, from `since` on; null when the week ends before it (or there is none).
      back: since && since <= to ? { n: sumDays(m.returned_week, since > from ? since : from, to), of: sumDays(m.active_week, since > from ? since : from, to) } : null,
    });
  }
  const month = sumDays(m.active_month, `${today.slice(0, 7)}-01`, today);
  return { weeks, month };
}

const dm = (d) => `${+d.slice(8, 10)}/${+d.slice(5, 7)}`;
const diff = (now, before) => (before ? ` (${now >= before ? '+' : ''}${Math.round(((now - before) / before) * 100)}% από την προηγούμενη)` : '');
// «N από M (P%)», or «—» with no data or M = 0.
export const backText = (b) => (b && b.of ? `${b.n} από ${b.of} (${Math.round((b.n / b.of) * 100)}%)` : '—');
const MONTHS = ['Ιανουάριο', 'Φεβρουάριο', 'Μάρτιο', 'Απρίλιο', 'Μάιο', 'Ιούνιο', 'Ιούλιο', 'Αύγουστο', 'Σεπτέμβριο', 'Οκτώβριο', 'Νοέμβριο', 'Δεκέμβριο'];

export function message(data, today = data.today) {
  const end = today === data.today ? `σήμερα ${dm(today)}` : `Κυριακή ${dm(today)}`;
  const lines = [`📊 Νούμερα χρήσης Telematica · εβδομάδα από Δευτέρα ${dm(mondayOf(today))} ως ${end}`];
  for (const city of Object.values(CITIES)) {
    const r = cityReport(data, city.id, today);
    const [prev, cur] = r.weeks.slice(-2);
    lines.push(
      '',
      `*${city.name.el}*`,
      `• Ενεργές συσκευές αυτή την εβδομάδα: ${cur.active}${diff(cur.active, prev.active)}`,
      `• Ξαναμπήκαν: ${backText(cur.back)}`,
      `• Νέες συσκευές: ${cur.newDev} · Εγκαταστάσεις: ${cur.install}`,
      `• Ενεργές συσκευές τον ${MONTHS[+today.slice(5, 7) - 1]} ως ${today === data.today ? 'τώρα' : dm(today)}: ${r.month}`,
      `• ${WEEKS} εβδομάδες (ενεργές): ${r.weeks.map((w) => `${dm(w.from)} ${w.partial ? '–' : w.active}`).join(' · ')}`,
    );
  }
  lines.push('', '_Ίδια νούμερα με το /stats. «–» = πριν από τις 60 μέρες που κρατάει η σελίδα. Οι ενεργές μετράνε από 6/12/2026. «Ξαναμπήκαν»: από τις ενεργές της εβδομάδας, όσες ήταν ενεργές και την προηγούμενη· μετράνε από την πρώτη μέρα με δεδομένα, πριν από αυτήν «—»._');
  return lines.join('\n');
}

// --scheduled: skip when this Athens week was already posted.
export const alreadyPosted = (state, today) => state?.week === mondayOf(today);

async function readState(file) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return null; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const token = process.env.STATS_TOKEN;
  const hook = process.env.SLACK_USAGE_WEBHOOK;
  if (!token || !hook) {
    console.log('::error::STATS_TOKEN or SLACK_USAGE_WEBHOOK is missing (repo secrets).');
    process.exit(1);
  }
  const stateFile = process.argv.find((a) => a.startsWith('--state='))?.slice(8);
  const scheduled = process.argv.includes('--scheduled');
  if (scheduled && stateFile && alreadyPosted(await readState(stateFile), reportDay(athensDate(Date.now()), true))) {
    console.log('skipped: this week was already posted');
    process.exit(0);
  }
  const api = process.env.STATS_API || 'https://api.projectcodehq.com';
  const r = await fetch(`${api}/api/admin/counts`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(20000) }).catch(() => null);
  if (!r?.ok) {
    console.log(`::error::/api/admin/counts did not answer (${r?.status ?? 'no answer'})`); // status only, never the body
    process.exit(1);
  }
  const data = await r.json();
  const day = reportDay(data.today, scheduled);
  const s = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: message(data, day) }), signal: AbortSignal.timeout(15000) }).catch(() => null);
  if (!s?.ok) {
    console.log(`::error::Slack did not accept the message (${s?.status ?? 'no answer'})`); // never print the hook
    process.exit(1);
  }
  if (stateFile) await writeFile(stateFile, JSON.stringify({ week: mondayOf(day) }));
  console.log('sent');
}
