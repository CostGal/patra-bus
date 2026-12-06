// Done cards → Slack (TEL-454). Run by .github/workflows/done-feed.yml every morning, or by hand.
// Every morning: one message with the Telematica cards of Code Tasks that became Done yesterday (Athens date), each
// with the person who did it. Every Monday morning: also the ranking of the week before (Monday to Sunday), in points.
// Credit = the card's Owner, the person who did the work. Review and merge give no credit (Kostas, 2026-12-06).
// Points come from the card's «Μέγεθος»: Μικρό 1, Μεσαίο 2, Μεγάλο 3; a card without one counts 1 and is named.
// The day of a card is «Completed on»; when that is empty, the day it was last edited.
// Read-only: it changes nothing in Notion. Posts nothing when there is nothing to say.
// Env: NOTION_TASKS_TOKEN (Notion integration with read access to Code Tasks),
//      SLACK_DONE_WEBHOOK (optional: without it, it only prints).
// Usage: node scripts/done-feed.mjs [--day|--week|--auto] [--dry]
//   --auto (default): yesterday's cards, plus last week's ranking on Mondays. --day / --week: only that one.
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

// 'YYYY-MM-DD' of an instant, in Athens.
export const athensDate = (d) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(d));
const addDays = (ymd, n) => { const d = new Date(`${ymd}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const weekday = (ymd) => new Date(`${ymd}T12:00:00Z`).getUTCDay(); // 0 = Sunday … 1 = Monday
const short = (ymd) => `${+ymd.slice(8, 10)}/${+ymd.slice(5, 7)}`;

// The day before `now` and the Monday-to-Sunday week before the one `now` is in (Athens dates).
export function ranges(now = new Date()) {
  const today = athensDate(now);
  const monday = addDays(today, -((weekday(today) + 6) % 7));
  return { day: [addDays(today, -1), addDays(today, -1)], week: [addDays(monday, -7), addDays(monday, -1)], isMonday: weekday(today) === 1 };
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
    date: pr['Completed on']?.date?.start?.slice(0, 10) || athensDate(p.last_edited_time),
    url: p.url,
  };
}

export const inRange = (c, [from, to]) => c.date >= from && c.date <= to;
const cut = (s, n = 110) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

export function dayMessage(cards, [d]) {
  if (!cards.length) return null;
  const lines = cards
    .sort((a, b) => a.tel.localeCompare(b.tel, 'en', { numeric: true }))
    .map((c) => `• <${c.url}|${c.tel}> · ${cut(c.text)} — *${c.who || 'χωρίς Owner'}* · ${c.size || 'χωρίς μέγεθος'}`);
  return [`✅ Έκλεισαν χθες (${short(d)}): ${cards.length} ${cards.length === 1 ? 'κάρτα' : 'κάρτες'}`, ...lines].join('\n');
}

export function weekMessage(cards, [from, to]) {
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

// Done Telematica cards that may fall on or after `from`: completed since then, or with no date and edited since then.
export async function fetchDone(token, from) {
  const since = `${addDays(from, -1)}T00:00:00Z`; // a day early: Athens is ahead of UTC; inRange() trims
  const filter = {
    and: [
      { property: 'Task status', status: { equals: 'Done' } },
      { property: 'Project', relation: { contains: PROJECT } },
      { or: [
        { property: 'Completed on', date: { on_or_after: addDays(from, -1) } },
        { and: [{ property: 'Completed on', date: { is_empty: true } }, { timestamp: 'last_edited_time', last_edited_time: { on_or_after: since } }] },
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
  if (dry) return;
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
  const r = ranges();
  const doDay = mode !== 'week';
  const doWeek = mode === 'week' || (mode === 'auto' && r.isMonday);
  const cards = await fetchDone(token, doWeek ? r.week[0] : r.day[0]);
  if (doDay) {
    const msg = dayMessage(cards.filter((c) => inRange(c, r.day)), r.day);
    if (msg) await postSlack(msg, dry); else console.log(`Nothing became Done on ${r.day[0]}.`);
  }
  if (doWeek) await postSlack(weekMessage(cards.filter((c) => inRange(c, r.week)), r.week), dry);
}
