// Done cards → Slack (TEL-454). Run by .github/workflows/done-feed.yml every evening, or by hand.
// Every day at 21:00 Athens: one message with the Telematica cards of Code Tasks that became Done since 21:00 the day
// before, each with the person who did it. On Sundays also the ranking of the week (the 7 days up to 21:00 Sunday).
// Credit = the card's Owner, the person who did the work. Review and merge give no credit (Kostas, 2026-12-06).
// Points come from the card's «Μέγεθος»: Μικρό 1, Μεσαίο 2, Μεγάλο 3; a card without one counts 1 and is named.
// When a card was closed: its last edit, if that was on its «Completed on» day (or it has no «Completed on»);
// otherwise 20:59 Athens on its «Completed on» day, so a later edit does not post it again.
// Read-only: it changes nothing in Notion. Posts nothing when there is nothing to say.
// Env: NOTION_TASKS_TOKEN (Notion integration with read access to Code Tasks),
//      SLACK_DONE_WEBHOOK (optional: without it, it only prints).
// Usage: node scripts/done-feed.mjs [--day|--week|--auto] [--dry] [--scheduled]
//   --auto (default): the day's cards, plus the week's ranking on Sundays. --day / --week: only that one.
//   --scheduled: do nothing unless it is 21:xx in Athens (the workflow runs at both 18:03 and 19:03 UTC, for summer
//   and winter time).
import { pathToFileURL } from 'node:url';

const API = 'https://api.notion.com/v1';
const DB = 'bd2280668f61461982284b30d13d581c'; // Code Tasks
const PROJECT = '515a54a5-07ec-4922-a7aa-1386664028be'; // Telematica
export const PEOPLE = {
  'ae70eca1-b5f8-4529-981c-da29e1882421': 'Kostas',
  'fffd872b-594c-8153-b363-000216b47319': 'Amarildo',
  '1c1ff10a-c8ac-4784-b593-72a94a9b012e': 'Fanis',
};
export const POINTS = { Μικρό: 1, Μεσαίο: 2, Μεγάλο: 3 };
const TZ = 'Europe/Athens';

// 'YYYY-MM-DD' and hour of an instant, in Athens.
export const athensDate = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(d));
export const athensHour = (d) => +new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', hourCycle: 'h23' }).format(new Date(d));
const addDays = (ymd, n) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = (ymd) => new Date(`${ymd}T12:00:00Z`).getUTCDay(); // 0 = Sunday … 1 = Monday
const short = (ymd) => `${+ymd.slice(8, 10)}/${+ymd.slice(5, 7)}`;

// The UTC instant (ms) of a wall-clock time in Athens (handles summer and winter time).
export function athensTime(ymd, h, m = 0) {
  const want = Date.UTC(+ymd.slice(0, 4), +ymd.slice(5, 7) - 1, +ymd.slice(8, 10), h, m);
  let t = want - 2 * 3600e3;
  for (let i = 0; i < 2; i++) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
    t += want - Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute);
  }
  return t;
}

// The last 21:00 Athens at or before `now` ends both windows: the day (24 h) and the week (7 days, ending on a Sunday).
export function ranges(now = new Date()) {
  const today = athensDate(now);
  const endDay = athensHour(now) >= 21 ? today : addDays(today, -1);
  const sunday = addDays(endDay, -weekday(endDay));
  return {
    day: { from: athensTime(addDays(endDay, -1), 21), to: athensTime(endDay, 21), label: endDay },
    week: { from: athensTime(addDays(sunday, -7), 21), to: athensTime(sunday, 21), label: [addDays(sunday, -6), sunday] },
    isSunday: weekday(endDay) === 0,
  };
}

// One Notion page → the few fields we use.
export function card(p) {
  const pr = p.properties || {};
  const id = pr.ID?.unique_id;
  const owners = pr.Owner?.people || [];
  const size = pr['Μέγεθος']?.select?.name || null;
  const what = (pr['Τι είναι']?.rich_text || []).map((t) => t.plain_text).join('').trim();
  const title = (pr.Task?.title || []).map((t) => t.plain_text).join('').trim();
  return {
    tel: id ? `${id.prefix || 'TEL'}-${id.number}` : 'TEL-?',
    text: what || title || '(χωρίς τίτλο)',
    who: owners.length ? PEOPLE[owners[0].id] || owners[0].name || 'Άγνωστος' : null,
    manyOwners: owners.length > 1,
    size,
    points: POINTS[size] ?? 1,
    at: closedAt(pr['Completed on']?.date?.start?.slice(0, 10), p.last_edited_time),
    url: p.url,
  };
}

export function closedAt(completed, edited) {
  const e = Date.parse(edited);
  if (!completed || athensDate(e) === completed) return e;
  return athensTime(completed, 20, 59);
}

export const inRange = (c, w) => c.at > w.from && c.at <= w.to;
const cut = (s, n = 110) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function dayMessage(cards, { label: d }) {
  if (!cards.length) return null;
  const lines = cards
    .sort((a, b) => a.tel.localeCompare(b.tel, 'en', { numeric: true }))
    .map((c) => `• <${c.url}|${c.tel}> · ${cut(c.text)} — *${c.who || 'χωρίς Owner'}* · ${c.size || 'χωρίς μέγεθος'}`);
  return [`✅ Έκλεισαν σήμερα (${short(d)}): ${cards.length} ${cards.length === 1 ? 'κάρτα' : 'κάρτες'}`, ...lines].join('\n');
}

export function weekMessage(cards, { label: [from, to] }) {
  const by = {};
  for (const name of Object.values(PEOPLE)) by[name] = { points: 0, count: 0 };
  for (const c of cards) {
    if (!c.who) continue;
    by[c.who] ??= { points: 0, count: 0 };
    by[c.who].points += c.points;
    by[c.who].count += 1;
  }
  const rows = Object.entries(by).sort((a, b) => b[1].points - a[1].points || b[1].count - a[1].count || a[0].localeCompare(b[0]));
  const medal = ['🥇', '🥈', '🥉'];
  let place = 0, last = null;
  const lines = rows.map(([name, s], i) => {
    if (!last || s.points !== last.points || s.count !== last.count) place = i;
    last = s;
    const icon = s.points ? medal[place] || '▫️' : '▫️';
    return `${icon} *${name}*: ${s.points} ${s.points === 1 ? 'πόντος' : 'πόντοι'} (${s.count} ${s.count === 1 ? 'κάρτα' : 'κάρτες'})`;
  });
  const notes = [];
  const noOwner = cards.filter((c) => !c.who).map((c) => c.tel);
  const noSize = cards.filter((c) => c.who && !c.size).map((c) => c.tel);
  const many = cards.filter((c) => c.manyOwners).map((c) => c.tel);
  if (noOwner.length) notes.push(`Χωρίς Owner, δεν μέτρησαν: ${noOwner.join(', ')}`);
  if (noSize.length) notes.push(`Χωρίς μέγεθος, μέτρησαν 1 πόντο: ${noSize.join(', ')}`);
  if (many.length) notes.push(`Πάνω από έναν Owner, μέτρησε ο πρώτος: ${many.join(', ')}`);
  return [
    `🏆 Κατάταξη εβδομάδας ${short(from)}–${short(to)}: ${cards.length} ${cards.length === 1 ? 'κάρτα' : 'κάρτες'} Done`,
    ...lines,
    ...notes,
    'Πόντοι: Μικρό 1 · Μεσαίο 2 · Μεγάλο 3. Credit = ο Owner, αυτός που έκανε τη δουλειά. Review και merge δεν μετράνε.',
  ].join('\n');
}

// Done Telematica cards that may have closed after `from` (ms): completed since the day before, or no date and edited since.
export async function fetchDone(token, from) {
  const day = addDays(athensDate(from), -1);
  const filter = {
    and: [
      { property: 'Task status', status: { equals: 'Done' } },
      { property: 'Project', relation: { contains: PROJECT } },
      { or: [
        { property: 'Completed on', date: { on_or_after: day } },
        // Notion allows only two levels of and/or; closedAt() puts cards with an older «Completed on» on their own day
        { timestamp: 'last_edited_time', last_edited_time: { on_or_after: new Date(from).toISOString() } },
      ] },
    ],
  };
  const out = [];
  let cursor;
  do {
    const r = await fetch(`${API}/databases/${DB}/query`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Notion-Version': '2022-06-28', 'Content-Type': 'application/json' },
      body: JSON.stringify({ filter, page_size: 100, ...(cursor ? { start_cursor: cursor } : {}) }),
      signal: AbortSignal.timeout(20000),
    });
    const b = await r.json().catch(() => null);
    if (!r.ok || !b) throw new Error(b?.message || `Notion HTTP ${r.status}`);
    out.push(...b.results.map(card));
    cursor = b.has_more ? b.next_cursor : undefined;
  } while (cursor);
  return out;
}

async function postSlack(text, dry) {
  console.log(`${text}\n`);
  if (dry) { if (process.env.GITHUB_ACTIONS) console.log(`::notice title=Dry run::${text.replace(/\n/g, '%0A')}`); return; }
  const hook = process.env.SLACK_DONE_WEBHOOK;
  if (!hook) return console.log('(no SLACK_DONE_WEBHOOK: not posted)');
  const r = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(15000) }).catch(() => null);
  if (!r?.ok) { console.log(`::error::Slack did not accept the message (${r?.status ?? 'no answer'})`); process.exitCode = 1; } // never print the hook
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const token = process.env.NOTION_TASKS_TOKEN;
  if (!token) { console.log('::error::NOTION_TASKS_TOKEN is missing'); process.exit(1); }
  const args = process.argv.slice(2);
  const dry = args.includes('--dry');
  const mode = args.includes('--day') ? 'day' : args.includes('--week') ? 'week' : 'auto';
  if (args.includes('--scheduled') && athensHour(new Date()) !== 21) { console.log('Not 21:xx in Athens: nothing to do.'); process.exit(0); }
  const r = ranges();
  if (args.includes('--test')) { // first test (TEL-454): from yesterday 00:00 Athens until now
    const today = athensDate(new Date());
    r.day = { from: athensTime(addDays(today, -1), 0), to: Date.now(), label: today, test: true };
  }
  const doDay = mode !== 'week';
  const doWeek = mode === 'week' || (mode === 'auto' && r.isSunday);
  try {
    const cards = await fetchDone(token, doWeek ? r.week.from : r.day.from);
    console.log(`Read ${cards.length} Done cards from Notion.`);
    if (doDay) {
      let msg = dayMessage(cards.filter((c) => inRange(c, r.day)), r.day);
      if (msg && r.day.test) msg = msg.replace(/^✅ Έκλεισαν σήμερα \([^)]*\)/, '🧪 Πρώτη δοκιμή · Done από χθες ως τώρα');
      if (msg) await postSlack(msg, dry); else console.log('::notice::Nothing became Done in this window.');
    }
    if (doWeek) await postSlack(weekMessage(cards.filter((c) => inRange(c, r.week)), r.week), dry);
  } catch (err) {
    console.log(`::error::${String(err?.message || err).replace(/\n/g, ' ').slice(0, 500)}`);
    process.exitCode = 1;
  }
}
