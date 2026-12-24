// Problem reports -> one page in a Notion database. Validation is shared with the app (web/js/report.js).
// Nothing is stored here: the report goes to Notion, and cleanReports() below puts it in Notion's trash after 12 months. The caller's IP is only used by the in-memory rate
// limiter in index.js and never reaches the payload below.
//
// Database schema this expects (property names are exact):
//   Name (title) · Category (select) · Status (select) · City (select) · Email (email) · Received (date)
// Secrets (wrangler secret put / worker/.dev.vars): NOTION_TOKEN (internal integration, shared with the database), NOTION_DB_ID.

import { isCity } from '../../web/js/cities.js';
import { versionBody } from './version.js';

const NOTION_PAGES = 'https://api.notion.com/v1/pages';
const NOTION_DATABASES = 'https://api.notion.com/v1/databases';
const NOTION_VERSION = '2022-06-28';
const FORWARD_MS = 8000;

export const MAX_REPORT_BYTES = 8192;
export const DAILY_MAX = 100; // reports forwarded per UTC day, all clients together: a flood stops here, not in Notion
const DAY_TTL_S = 2 * 86400;

const CATEGORY = { data: 'Data', app: 'App', idea: 'Idea', other: 'Other' };

// First line of the message, one line, at most `max` code points.
function headline(message, max = 70) {
  const line = Array.from(message.split('\n')[0].replace(/\s+/g, ' ').trim());
  return line.length > max ? `${line.slice(0, max - 1).join('')}…` : line.join('');
}

const text = (content) => [{ type: 'text', text: { content } }];

// Body of POST /v1/pages for a validated report (see validateReport).
// `worker`: which release and commit of this worker took the report (TEL-214); from its own env, never from the device.
export function notionPage(v, { dbId, now, preview = false, worker = versionBody() }) {
  const properties = {
    Name: { title: text(`${preview ? '[preview] ' : ''}${CATEGORY[v.category]}: ${headline(v.message)}`) },
    Category: { select: { name: CATEGORY[v.category] } },
    Status: { select: { name: 'New' } },
    Received: { date: { start: new Date(now).toISOString() } },
  };
  // Only a city we serve becomes a select option in Notion (TEL-402): anything else would add a new option there.
  if (isCity(v.diag.city)) properties.City = { select: { name: v.diag.city } };
  if (v.email) properties.Email = { email: v.email };
  return {
    parent: { database_id: dbId },
    properties,
    children: [
      { object: 'block', type: 'paragraph', paragraph: { rich_text: text(v.message) } },
      { object: 'block', type: 'heading_3', heading_3: { rich_text: text('Diagnostics') } },
      { object: 'block', type: 'code', code: { language: 'json', rich_text: text(JSON.stringify({ ...v.diag, worker: { app: worker.app, build: worker.build } }, null, 2)) } },
    ],
  };
}

const notionHeaders = (env) => ({ Authorization: `Bearer ${env.NOTION_TOKEN}`, 'Notion-Version': NOTION_VERSION, 'Content-Type': 'application/json' });
const timeLimit = () => (typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(FORWARD_MS) : undefined);

export class ForwardError extends Error {
  constructor(status) {
    super(`notion ${status}`);
    this.status = status;
  }
}

// `preview`: the report came from a preview deployment, so the title says so.
// Throws ForwardError (never with the report's content in the message). `fetchFn` is injectable for tests.
export async function forwardReport(env, v, now, fetchFn = (...a) => fetch(...a), { preview = false } = {}) {
  let res;
  try {
    res = await fetchFn(NOTION_PAGES, {
      method: 'POST',
      headers: notionHeaders(env),
      body: JSON.stringify(notionPage(v, { dbId: env.NOTION_DB_ID, now, preview, worker: versionBody(env) })),
      signal: timeLimit(),
    });
  } catch {
    throw new ForwardError(0);
  }
  if (!res.ok) throw new ForwardError(res.status);
}

// Global daily cap in KV (best effort: a read-modify-write, so a burst can overshoot slightly; KV down = fail open).
// -> true when this report may go through.
export async function takeDailySlot(env, now) {
  const key = `report-day/${new Date(now).toISOString().slice(0, 10)}`;
  try {
    const n = Number(await env.KV.get(key)) || 0;
    if (n >= DAILY_MAX) return false;
    await env.KV.put(key, String(n + 1), { expirationTtl: DAY_TTL_S });
  } catch { /* no cap rather than no reports */ }
  return true;
}

// ---- 12 months, then the trash ----
// The privacy text promises that a report is deleted after 12 months, and nobody has to remember it: the cron
// trigger calls cleanReports() and once per UTC day it moves the older ones to Notion's trash. Notion empties the trash
// by itself; the API cannot delete for good. Until then a page can be restored by hand.
export const KEEP_MONTHS = 12;
export const CLEAN_MAX = 20; // pages per day: a mistake stays small, and the run stays under Cloudflare's 50 requests
export const CLEAN_KEY = 'report-clean'; // KV: {day, ok, deleted, failed}, the last run, numbers only (shown on /health)

// Reports made before this moment are past their 12 months.
export function reportCutoff(now) {
  const d = new Date(now);
  d.setUTCMonth(d.getUTCMonth() - KEEP_MONTHS);
  return d.getTime();
}

// Is this page a report, and old enough? Notion already filtered by date; checked again here because this deletes. The
// properties are the ones notionPage() writes: with a wrong NOTION_DB_ID, pages of another database are left alone.
// `created_time` is Notion's own and nobody can edit it, unlike Received.
export function isOldReport(page, cutoff) {
  const made = Date.parse(page?.created_time);
  return Number.isFinite(made) && made < cutoff && !!page.properties?.Category && !!page.properties?.Received;
}

// -> null when there was nothing to do (already ran today, or no Notion secrets: staging), else what the run did.
// Never throws, and logs only numbers: nothing of a report.
export async function cleanReports(env, now = Date.now(), fetchFn = (...a) => fetch(...a)) {
  if (!env.NOTION_TOKEN || !env.NOTION_DB_ID) return null;
  const day = new Date(now).toISOString().slice(0, 10);
  try {
    if ((await env.KV.get(CLEAN_KEY, 'json'))?.day === day) return null;
  } catch {
    return null; // KV down: the next timer tick tries again
  }
  const call = async (url, method, body) => {
    const res = await fetchFn(url, { method, headers: notionHeaders(env), body: JSON.stringify(body), signal: timeLimit() });
    if (!res.ok) throw new ForwardError(res.status);
    return res.json();
  };
  const cutoff = reportCutoff(now);
  const out = { day, ok: true, deleted: 0, failed: 0 };
  try {
    const found = await call(`${NOTION_DATABASES}/${env.NOTION_DB_ID}/query`, 'POST', {
      filter: { timestamp: 'created_time', created_time: { before: new Date(cutoff).toISOString() } },
      sorts: [{ timestamp: 'created_time', direction: 'ascending' }],
      page_size: CLEAN_MAX,
    });
    for (const page of found.results.filter((p) => isOldReport(p, cutoff)).slice(0, CLEAN_MAX)) {
      try {
        await call(`${NOTION_PAGES}/${page.id}`, 'PATCH', { in_trash: true });
        out.deleted += 1;
      } catch {
        out.failed += 1;
      }
    }
    out.ok = out.failed === 0;
  } catch (err) {
    out.ok = false;
    console.error(`report-clean: ${err instanceof ForwardError ? err.message : 'failed'}`);
  }
  if (out.deleted || out.failed) console.log(`report-clean: ${out.deleted} deleted, ${out.failed} failed`);
  try {
    await env.KV.put(CLEAN_KEY, JSON.stringify(out));
  } catch { /* the next tick runs again: the same old pages, nothing more */ }
  return out;
}
