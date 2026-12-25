// Timetable watch (TEL-516). Run once a day by .github/workflows/timetable-watch.yml.
// Reads the public pages of the Patras city bus operator (astikopatras.gr): the home page (notices and latest
// announcements), the list of lines and every line page. Compares their visible text with the last time it read them
// and posts ONE Slack message (#07-alerts) only when something changed. It never changes the app's data: a person
// looks and decides. Rules and what to do with a message: docs/CI-AND-DEPLOY.md, «Timetable watch».
// Good manners: one request per page per day, one at a time with a pause. When the site shows its bot check, we do
// not get around it: the page counts as «not read», and after 3 in a row the run stops asking.
// Env: SLACK_ALERTS_WEBHOOK (needed to post), STATE_FILE.
// Usage: node scripts/timetable-watch.mjs [--dry]   (--dry: print, never post, never save)
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

export const SITE = 'https://www.astikopatras.gr';
export const HOME = '/';
export const LINES = '/grammes';
const PAUSE_MS = 5000;
const MAX_LINE_PAGES = 40; // 23 today; a broken list must not turn into a crawl
export const BLOCKS_TO_STOP = 3;
export const DAYS_TO_REPORT = 2; // days in a row a page was not read before we say so (a single miss is common)
export const REMIND_EVERY = 7;
const MAX_ITEMS = 12; // per page in the message
const MAX_TEXT = 3500; // Slack cuts long messages

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', laquo: '«', raquo: '»' };
const decode = (s) => s
  .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
  .replace(/&([a-z]+);/gi, (m, n) => ENTITIES[n.toLowerCase()] ?? m);

// The text a visitor sees, one item per line. Old tables that the operator keeps in HTML comments are left out.
export function visibleText(html) {
  return decode(html.replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|noscript)\b[\s\S]*?<\/\1>/gi, '').replace(/<[^>]+>/g, '\n'))
    .split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

export const linePaths = (html) => [...new Set([...html.matchAll(/href="(\/grammes\/[a-z0-9-]+\/[a-z0-9-]+)"/g)].map((m) => m[1]))].sort();

// A real page of the operator, or null (bot check, error page, half answer).
export function readPage(status, html) {
  if (status !== 200 || /One moment, please|request is being verified/i.test(html)) return null;
  return /<title>[^<]*Αστικές Συγκοινωνίες Πατρών/.test(html) && /<\/html>/i.test(html) ? html : null;
}

// Lines that are more often in b than in a, in b's order.
const extra = (a, b) => {
  const left = new Map();
  for (const l of a) left.set(l, (left.get(l) || 0) + 1);
  return b.filter((l) => { const n = left.get(l) || 0; if (n) left.set(l, n - 1); return !n; });
};
export function diff(before, after) {
  const added = extra(before, after);
  const removed = extra(after, before);
  const moved = !added.length && !removed.length && before.some((l, i) => l !== after[i]);
  return added.length || removed.length || moved ? { added, removed, moved } : null;
}

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const items = (list) => {
  const shown = list.slice(0, MAX_ITEMS).map((l) => esc(l.length > 160 ? `${l.slice(0, 160)}…` : l)).join(' · ');
  return list.length > MAX_ITEMS ? `${shown} … και άλλα ${list.length - MAX_ITEMS}` : shown;
};
const nameOf = (path, title) => (path === HOME ? 'Αρχική σελίδα και ανακοινώσεις' : path === LINES ? 'Λίστα γραμμών' : title || path.split('/').pop());
const link = (path, title) => `<${SITE}${path}|${esc(nameOf(path, title))}>`;

// prev state + today's pages -> { state, text }. Pure, so the unit test covers the rules.
// pages: { path: { lines, title } | null }, null = not read. lineList: today's line pages, null = list not read.
// state: { day, pages: { path: { lines, title, missed } } }. text is null when there is nothing to say.
export function decide(prev, pages, lineList, day) {
  const old = prev?.pages || {};
  const first = !Object.values(old).some((p) => p.lines);
  const next = {};
  const changed = [];
  const news = [];
  const gone = [];
  const unread = [];
  const seen = new Set(); // the same new line on many pages (footer, prices) is said once
  for (const [path, page] of Object.entries(pages)) {
    const was = old[path];
    if (!page) {
      const missed = (was?.missed || 0) + 1;
      next[path] = { lines: was?.lines ?? null, title: was?.title ?? null, missed };
      if (missed >= DAYS_TO_REPORT && (missed - DAYS_TO_REPORT) % REMIND_EVERY === 0) unread.push([path, missed]);
      continue;
    }
    next[path] = { ...page, missed: 0 };
    if (first) continue;
    if (!was) { news.push(`🆕 Νέα σελίδα γραμμής: ${link(path, page.title)}`); continue; }
    if (!was.lines) continue; // read for the first time today: nothing to compare with
    const d = diff(was.lines, page.lines);
    if (!d) continue;
    const added = d.added.filter((l) => !seen.has(`+${l}`));
    const removed = d.removed.filter((l) => !seen.has(`-${l}`));
    if (!d.moved && !added.length && !removed.length) continue;
    added.forEach((l) => seen.add(`+${l}`));
    removed.forEach((l) => seen.add(`-${l}`));
    changed.push([
      `• ${link(path, page.title)}`,
      added.length && `   Μπήκαν: ${items(added)}`,
      removed.length && `   Βγήκαν: ${items(removed)}`,
      d.moved && '   Ίδια στοιχεία, σε άλλη σειρά.',
    ].filter(Boolean).join('\n'));
  }
  for (const [path, p] of Object.entries(old)) {
    if (path in next) continue;
    if (lineList) gone.push(`🗑️ Έφυγε από τη λίστα: ${esc(nameOf(path, p.title))}`);
    else next[path] = p;
  }

  const read = Object.values(pages).filter(Boolean).length;
  const total = Object.keys(pages).length;
  const parts = [];
  if (!read) {
    // Nothing at all: say it on the first day, then once a week.
    const down = Math.min(...Object.values(next).map((p) => p.missed));
    if ((down - 1) % REMIND_EVERY === 0) parts.push(`⚠️ Δεν μπόρεσα να διαβάσω τη σελίδα του Αστικού ΚΤΕΛ (${down === 1 ? 'σήμερα' : `${down} μέρες`}). Δες το εσύ: ${SITE}`);
  } else {
    if (first) parts.push(`👀 Ο φύλακας προγράμματος ξεκινά από σήμερα. Διάβασα ${read} από ${total} σελίδες. Αν κάτι άλλαξε πιο πριν, δεν το ξέρω.`);
    if (changed.length || news.length || gone.length) parts.push('🚌 Άλλαξε κάτι στη σελίδα του Αστικού ΚΤΕΛ Πατρών', ...changed, ...news, ...gone);
    if (unread.length) parts.push(`⚠️ Δεν μπόρεσα να διαβάσω, δες το εσύ:\n${unread.map(([p, n]) => `• ${link(p, next[p].title)} (${n} μέρες)`).join('\n')}`);
    if (changed.length || news.length || gone.length) parts.push('Η εφαρμογή δεν άλλαξε. Κάποιος αποφασίζει αν θέλει νέο πρόγραμμα.');
  }
  let text = parts.join('\n') || null;
  if (text?.length > MAX_TEXT) text = `${text.slice(0, text.lastIndexOf('\n', MAX_TEXT))}\n… και άλλα. Δες τη σελίδα: ${SITE}${LINES}`;
  return { state: { day, pages: next }, text };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const titleOf = (html) => decode(/<title>([^<]*)/.exec(html)?.[1] ?? '').split(' - Αστικές')[0].trim();

async function getPage(path) {
  try {
    const r = await fetch(SITE + path, { headers: { 'User-Agent': 'timetable-watch/1.0' }, signal: AbortSignal.timeout(20000) });
    return readPage(r.status, await r.text());
  } catch { return null; }
}

// get and pause are arguments so the unit test runs without network.
export async function readSite(prev, get = getPage, pause = () => sleep(PAUSE_MS)) {
  const pages = {};
  let blocked = 0;
  const visit = async (path) => {
    if (blocked >= BLOCKS_TO_STOP) { pages[path] = null; return null; }
    if (Object.keys(pages).length) await pause();
    const html = await get(path);
    blocked = html ? 0 : blocked + 1;
    pages[path] = html ? { lines: visibleText(html), title: titleOf(html) } : null;
    return html;
  };
  await visit(HOME);
  const list = await visit(LINES);
  const found = list ? linePaths(list) : [];
  const lineList = found.length ? found.slice(0, MAX_LINE_PAGES) : null;
  const known = Object.keys(prev?.pages || {}).filter((p) => p !== HOME && p !== LINES);
  // Pages that were read last time go first, the blocked ones last and in random order, so that stopping after a few
  // blocks never costs us a page that works, and each blocked one gets its turn.
  const rank = new Map((lineList ?? known).map((p) => [p, prev?.pages?.[p]?.missed ? 1 + Math.random() : 0]));
  for (const path of [...rank.keys()].sort((a, b) => rank.get(a) - rank.get(b))) await visit(path);
  return { pages, lineList };
}

async function postSlack(text) {
  const hook = process.env.SLACK_ALERTS_WEBHOOK;
  if (!hook) throw new Error('SLACK_ALERTS_WEBHOOK is missing: the message was not sent');
  const r = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, unfurl_links: false }), signal: AbortSignal.timeout(15000) }).catch(() => null);
  if (!r?.ok) throw new Error(`Slack did not accept the message (${r?.status ?? 'no answer'})`); // never print the hook
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dry = process.argv.includes('--dry');
  const file = process.env.STATE_FILE || '.timetable-watch/state.json';
  const prev = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'));
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Athens' });
  if (prev.day === day && !dry) {
    console.log(`Already read today (${day}): nothing to do.`);
  } else {
    const { pages, lineList } = await readSite(prev);
    for (const [p, v] of Object.entries(pages)) console.log(`${v ? 'READ' : 'MISS'} ${p}`);
    const { state, text } = decide(prev, pages, lineList, day);
    console.log(text ?? 'No change.');
    if (!dry) {
      // Post first, save after: if Slack fails, the run is red and tomorrow's run still finds the change.
      if (text) await postSlack(text);
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, JSON.stringify(state));
    }
  }
}
