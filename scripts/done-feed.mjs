// Done cards → Slack (TEL-454). Run by .github/workflows/done-feed.yml every evening, or by hand.
// Every evening (21:00 Athens): one message with the Telematica cards of Code Tasks that became Done and were not posted
// yet, each with the person who did it. After a Sunday 21:00 also the ranking of that week (the 7 days up to 21:00 Sunday).
// TEL-460: GitHub can start a scheduled run hours late (6/12: at 02:04 and 03:00), so the script does not trust the
// clock. It keeps a small state between runs (file in the Actions cache: when it last posted, which cards it posted,
// which week it ranked) and sends whatever is still unsent, whenever it runs. Without a state it starts from 21:00 the
// day before.
// Credit = the card's Owner, the person who did the work. Review and merge give no credit (Kostas, 2026-12-06).
// Points are automatic (Kostas, 2026-12-06): from the size of the card's PR (field «PR»), lines added + removed,
// leaving out generated data and lock files: up to 50 → 1, up to 300 → 2, more → 3. A card without a PR counts 1.
// When a card was closed: its last edit, if that was on its «Completed on» day (or it has no «Completed on»);
// otherwise 20:59 Athens on its «Completed on» day, so a later edit does not post it again.
// Read-only: it changes nothing in Notion. Posts nothing when there is nothing to say.
// Env: NOTION_TASKS_TOKEN (Notion integration with read access to Code Tasks),
//      SLACK_DONE_WEBHOOK (optional: without it, it only prints).
// Usage: node scripts/done-feed.mjs [--day|--week|--auto] [--dry] [--scheduled] [--state=FILE] [--since=YYYY-MM-DDTHH:MM]
//   --auto (default): the unsent cards, plus the week's ranking when one is due. --day / --week: only that one
//   (--week posts the last finished week even if it was posted).
//   --scheduled: skip when it is too early (before 21:00 Athens; late runs until 12:00 still count) or when it already
//   posted in the last 12 hours (the workflow runs at both 18:03 and 19:03 UTC, for summer and winter time).
//   --state: the state file (read, and written after a real post). --since: start from this Athens time instead
//   (to catch up by hand).
import { pathToFileURL } from 'node:url';

const API = 'https://api.notion.com/v1';
const DB = 'bd2280668f61461982284b30d13d581c'; // Code Tasks
const PROJECT = '515a54a5-07ec-4922-a7aa-1386664028be'; // Telematica
export const PEOPLE = {
  'ae70eca1-b5f8-4529-981c-da29e1882421': 'Kostas',
  'fffd872b-594c-8153-b363-000216b47319': 'Amarildo',
  '1c1ff10a-c8ac-4784-b593-72a94a9b012e': 'Fanis',
};
export const REPO = 'CostGal/patra-bus';
// Generated or bulk files: they do not say how much work a PR was.
export const SKIP = [/^web\/data\//, /^tests\/fixtures\//, /(^|\/)package-lock\.json$/, /\.snap$/, /^docs\/screens\//];
export const pointsFor = (lines) => (lines == null ? 1 : lines <= 50 ? 1 : lines <= 300 ? 2 : 3);
export const prNumber = (url) => (url || '').match(/github\.com\/CostGal\/patra-bus\/pull\/(\d+)/i)?.[1] || null;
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
  const what = (pr['Τι είναι']?.rich_text || []).map((t) => t.plain_text).join('').trim();
  const title = (pr.Task?.title || []).map((t) => t.plain_text).join('').trim();
  return {
    tel: id ? `${id.prefix || 'TEL'}-${id.number}` : 'TEL-?',
    text: what || title || '(χωρίς τίτλο)',
    who: owners.length ? PEOPLE[owners[0].id] || owners[0].name || 'Άγνωστος' : null,
    manyOwners: owners.length > 1,
    // TEL-477: work Claude did gets its own line, not its Owner's. Known for sure from the PR branch (addAuthors);
    // until then, and for a card without a PR, from «Agent-ready» = Claude.
    byClaude: pr['Agent-ready']?.select?.name === 'Claude',
    pr: prNumber(pr.PR?.url),
    lines: null,
    points: 1,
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

// TEL-460: what still needs posting, given the state of the last post ({ last: ms, posted: { 'TEL-n': ms }, week }).
// A card goes once: when it is Done, not in `posted`, and closed after the last post. With a state, 2 days of slack
// catch a card whose close time moved back to 20:59 of its «Completed on» day (closedAt) after the last run.
const DAY = 24 * 3600e3;
// TEL-477: the slack never reaches back before the state's first post (`since`): cards from before it were posted
// without being written down, so 8/12 counted the 6/12 cards again. An older state without `since` starts from `last`.
export function pending(cards, state, now = Date.now()) {
  const from = state?.last ?? ranges(new Date(now)).day.from;
  const slack = state?.last ? 2 * DAY : 0;
  const floor = Math.max(from - slack, state?.since ?? state?.last ?? -Infinity);
  const posted = state?.posted || {};
  return { from, cards: cards.filter((c) => !posted[c.tel] && c.at > floor && c.at <= now) };
}

// The week to rank, or null: the last week that ended (Sunday 21:00), if it was not ranked yet. Without a state, only
// in the 30 hours after it ended, so a lost state does not post an old week again.
export function weekDue(state, now = Date.now()) {
  const { week } = ranges(new Date(now));
  if (state?.week) return state.week < week.label[1] ? week : null;
  return now - week.to < 30 * 3600e3 ? week : null;
}

// The state after a real post: drop cards posted more than 30 days ago, so the file stays small.
export function nextState(state, sent, now = Date.now()) {
  const posted = Object.fromEntries(Object.entries(state?.posted || {}).filter(([, t]) => now - t < 30 * DAY));
  for (const c of sent) posted[c.tel] = now;
  return { last: now, since: state?.since ?? state?.last ?? now, posted, week: state?.week ?? null };
}

// Scheduled runs: skip when too early in the evening, or when the other cron line already posted (summer time).
export function skipScheduled(state, now = Date.now()) {
  const h = athensHour(now);
  if (h < 21 && h >= 12) return 'Before 21:00 in Athens: nothing to do.';
  if (state?.last && now - state.last < 12 * 3600e3) return 'Already posted in the last 12 hours: nothing to do.';
  return null;
}
const LIST = 'https://www.notion.so/bd2280668f61461982284b30d13d581c'; // Code Tasks

// Per person: cards closed (and points) and cards still open (In progress or In review). Everyone is always listed.
// TEL-477 (Kostas, 2026-12-09): Claude's work is its own last line, outside the ranking, not its Owner's.
export const CLAUDE = 'Claude';
export function tally(done, open) {
  const by = {};
  for (const name of Object.values(PEOPLE)) by[name] = { done: 0, points: 0, open: 0 };
  const bot = { done: 0, points: 0, open: 0 };
  const row = (c) => (c.byClaude ? bot : c.who ? (by[c.who] ??= { done: 0, points: 0, open: 0 }) : null);
  for (const c of done) { const r = row(c); if (r) { r.done += 1; r.points += c.points; } }
  for (const c of open) { const r = row(c); if (r) r.open += 1; }
  const people = Object.entries(by).sort((a, b) => b[1].points - a[1].points || b[1].done - a[1].done || a[0].localeCompare(b[0]));
  return [...people, [CLAUDE, bot]];
}

function footer(done, week = false) {
  const out = [];
  const noOwner = done.filter((c) => !c.who && !c.byClaude).length;
  const noPr = done.filter((c) => (c.who || c.byClaude) && !c.pr).length;
  if (noOwner) out.push(`⚠️ ${noOwner} χωρίς Owner (δεν μετράνε)`);
  if (week && noPr) out.push(`${noPr} χωρίς PR (1 πόντος)`);
  out.push(`<${LIST}|Οι κάρτες στο Notion>`);
  return out.join(' · ');
}

// Short on purpose (Kostas, 2026-12-06): one line per person, numbers only. Nothing closed → no message.
// The title names the day; a late run (after midnight) still names the evening it belongs to. A catch-up names the span.
export function dayMessage(done, open, { label: d, from }) {
  if (!done.length) return null;
  const start = from == null ? d : athensDate(from + 3 * 3600e3);
  const title = start < d ? `📊 *${short(start)}–${short(d)}*` : `📊 *Σήμερα ${short(d)}*`;
  const lines = tally(done, open).map(([name, s]) => `${name === CLAUDE ? '🤖 ' : ''}*${name}*   ✅ ${s.done}   🔄 ${s.open}`);
  return [title, ...lines, `_✅ έκλεισαν${start < d ? '' : ' σήμερα'} · 🔄 ανοιχτές τώρα_`, footer(done)].join('\n');
}
export const dayLabel = (now = Date.now()) => athensDate(now - 6 * 3600e3);

export function weekMessage(done, open, { label: [from, to] }) {
  const medal = ['🥇', '🥈', '🥉'];
  let place = 0, last = null;
  const lines = tally(done, open).map(([name, s], i) => {
    if (name === CLAUDE) return `🤖 *${name}*   ✅ ${s.done}   ⭐ ${s.points}   🔄 ${s.open}   _(εκτός κατάταξης)_`;
    if (!last || s.points !== last.points || s.done !== last.done) place = i;
    last = s;
    return `${s.points ? medal[place] || '▫️' : '▫️'} *${name}*   ✅ ${s.done}   ⭐ ${s.points}   🔄 ${s.open}`;
  });
  return [`🏆 *Εβδομάδα ${short(from)}–${short(to)}*`, ...lines, `_✅ έκλεισαν · ⭐ πόντοι από το μέγεθος του PR (ως 50 γραμμές 1, ως 300 2, πάνω 3) · 🔄 ανοιχτές τώρα_`, footer(done, true)].join('\n');
}

// TEL-477: who wrote a PR's code, from its branch (CLAUDE.md rule 2: <who>/TEL-<id>-<slug>). null when unknown.
export const BRANCH_PEOPLE = { kostas: 'Kostas', amarildo: 'Amarildo', fanis: 'Fanis' };
export function authorOf(ref) {
  const who = String(ref || '').split('/')[0].toLowerCase();
  return who === 'claude' ? CLAUDE : BRANCH_PEOPLE[who] || null;
}
async function prBranch(n, token) {
  const r = await fetch(`https://api.github.com/repos/${REPO}/pulls/${n}`, {
    headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    signal: AbortSignal.timeout(15000),
  }).catch(() => null);
  return r?.ok ? (await r.json())?.head?.ref : null;
}
export function applyAuthor(c, author) {
  if (author === CLAUDE) c.byClaude = true;
  else if (author) { c.byClaude = false; c.who = author; }
  return c;
}
export async function addAuthors(cards, token) {
  for (const c of cards) if (c.pr) applyAuthor(c, authorOf(await prBranch(c.pr, token)));
  return cards;
}

// Lines changed in a PR, without SKIP files. null when GitHub cannot be read (the card then counts 1).
export async function prLines(n, token) {
  let total = 0;
  for (let page = 1; page <= 10; page++) {
    const r = await fetch(`https://api.github.com/repos/${REPO}/pulls/${n}/files?per_page=100&page=${page}`, {
      headers: { Accept: 'application/vnd.github+json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      signal: AbortSignal.timeout(15000),
    }).catch(() => null);
    if (!r?.ok) return null;
    const files = await r.json();
    for (const f of files) if (!SKIP.some((re) => re.test(f.filename))) total += (f.additions || 0) + (f.deletions || 0);
    if (files.length < 100) break;
  }
  return total;
}

export async function addPoints(cards, token) {
  for (const c of cards) {
    if (!c.pr) continue;
    c.lines = await prLines(c.pr, token);
    c.points = pointsFor(c.lines);
  }
  return cards;
}

// Done Telematica cards that may have closed after `from` (ms): completed since the day before, or no date and edited since.
export async function fetchDone(token, from) {
  return query(token, doneFilter(from));
}

// Telematica cards started but not finished: In progress or In review.
export async function fetchOpen(token) {
  return query(token, { and: [
    { property: 'Project', relation: { contains: PROJECT } },
    { or: [{ property: 'Task status', status: { equals: 'In progress' } }, { property: 'Task status', status: { equals: 'In review' } }] },
  ] });
}

function doneFilter(from) {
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
  return filter;
}

async function query(token, filter) {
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

async function readState(file) {
  if (!file) return null;
  const { readFile } = await import('node:fs/promises');
  try { const st = JSON.parse(await readFile(file, 'utf8')); return typeof st?.last === 'number' ? st : null; } catch { return null; }
}
async function writeState(file, st) {
  if (!file) return;
  const { writeFile } = await import('node:fs/promises');
  await writeFile(file, JSON.stringify(st));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const token = process.env.NOTION_TASKS_TOKEN;
  if (!token) { console.log('::error::NOTION_TASKS_TOKEN is missing'); process.exit(1); }
  const args = process.argv.slice(2);
  const opt = (k) => args.find((a) => a.startsWith(`--${k}=`))?.slice(k.length + 3) || null;
  const dry = args.includes('--dry');
  const mode = args.includes('--day') ? 'day' : args.includes('--week') ? 'week' : 'auto';
  const file = opt('state');
  const since = opt('since');
  const now = Date.now();
  let state = await readState(file);
  console.log(state ? `Last post: ${new Date(state.last).toISOString()}.` : 'No state from an earlier run.');
  if (since) {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(since)) { console.log('::error::--since must look like 2026-12-06T09:00'); process.exit(1); }
    state = { ...(state || {}), last: athensTime(since.slice(0, 10), +since.slice(11, 13), +since.slice(14, 16)), posted: state?.posted || {} };
  }
  if (args.includes('--scheduled') && !since) {
    const why = skipScheduled(state, now);
    if (why) { console.log(why); process.exit(0); }
  }
  const doDay = mode !== 'week';
  const week = mode === 'week' ? ranges(new Date(now)).week : mode === 'auto' ? weekDue(state, now) : null;
  try {
    const { from } = pending([], state, now);
    const cards = await fetchDone(token, Math.min(from - 2 * DAY, week ? week.from : Infinity));
    const open = await fetchOpen(token);
    console.log(`Read ${cards.length} Done and ${open.length} open cards from Notion.`);
    let next = state;
    if (doDay) {
      const todo = pending(cards, state, now).cards;
      await addAuthors(todo, process.env.GITHUB_TOKEN);
      const msg = dayMessage(todo, open, { label: dayLabel(now), from });
      if (msg) await postSlack(msg, dry); else console.log('::notice::Nothing new became Done since the last post.');
      if (!process.exitCode) next = nextState(state, msg ? todo : [], now);
    }
    if (week) {
      const inWeek = cards.filter((c) => inRange(c, week));
      await addAuthors(inWeek, process.env.GITHUB_TOKEN);
      await addPoints(inWeek, process.env.GITHUB_TOKEN);
      const failed = process.exitCode;
      await postSlack(weekMessage(inWeek, open, week), dry);
      if (process.exitCode === failed && next) next = { ...next, week: week.label[1] };
    }
    // Only a real post moves the state on; a refused message is tried again at the next run.
    if (!dry && next && next !== state) await writeState(file, next);
  } catch (err) {
    console.log(`::error::${String(err?.message || err).replace(/\n/g, ' ').slice(0, 500)}`);
    process.exitCode = 1;
  }
}
