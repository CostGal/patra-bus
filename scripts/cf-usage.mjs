// Cloudflare free-plan usage check (TEL-25). Run by .github/workflows/cf-usage.yml once a month, or by hand.
// Reads the last 30 full days (UTC) of account usage from Cloudflare's GraphQL Analytics API and posts one message to
// Slack #alerts: one line per metric with the worst day against the free daily limit (🟡 from 70%, 🔴 from 90%).
// Free limits are per account and per UTC day, so production and staging are added together.
// Limits checked against the Cloudflare docs on 2026-12-05 (Workers limits, KV pricing, Durable Objects pricing).
// Env: CLOUDFLARE_USAGE_TOKEN (read-only token, "Account Analytics: Read"), CLOUDFLARE_ACCOUNT_ID,
//      SLACK_ALERTS_WEBHOOK (optional: without it, it only prints).
// Usage: node scripts/cf-usage.mjs [--dry]   (--dry: print, never post)
import { pathToFileURL } from 'node:url';

const API = 'https://api.cloudflare.com/client/v4/graphql';
export const DAYS = 30;
export const WARN = 0.7;
export const BAD = 0.9;
const STAGING = 'patra-bus-staging';

// One entry per metric: label for Slack, free daily limit, the dataset to read and how to turn its rows into
// { date -> amount } (and, where the dataset has scriptName, the staging share).
export const METRICS = [
  { id: 'workers', label: 'Αιτήματα worker', limit: 100_000, dataset: 'workersInvocationsAdaptive', fields: 'sum { requests } dimensions { date scriptName }', value: (r) => r.sum.requests },
  { id: 'kv_read', label: 'KV αναγνώσεις', limit: 100_000, dataset: 'kvOperationsAdaptiveGroups', fields: 'sum { requests } dimensions { date actionType }', value: (r) => (r.dimensions.actionType === 'read' ? r.sum.requests : 0) },
  { id: 'kv_write', label: 'KV εγγραφές', limit: 1_000, dataset: 'kvOperationsAdaptiveGroups', fields: 'sum { requests } dimensions { date actionType }', value: (r) => (r.dimensions.actionType === 'write' ? r.sum.requests : 0) },
  { id: 'kv_delete', label: 'KV διαγραφές', limit: 1_000, dataset: 'kvOperationsAdaptiveGroups', fields: 'sum { requests } dimensions { date actionType }', value: (r) => (r.dimensions.actionType === 'delete' ? r.sum.requests : 0) },
  { id: 'kv_list', label: 'KV λίστες', limit: 1_000, dataset: 'kvOperationsAdaptiveGroups', fields: 'sum { requests } dimensions { date actionType }', value: (r) => (r.dimensions.actionType === 'list' ? r.sum.requests : 0) },
  { id: 'do_req', label: 'Αιτήματα Durable Objects', limit: 100_000, dataset: 'durableObjectsInvocationsAdaptiveGroups', fields: 'sum { requests } dimensions { date scriptName }', value: (r) => r.sum.requests },
  // activeTime is in microseconds; Cloudflare bills 128 MB per active object, so GB-s = seconds × 0.125.
  { id: 'do_gbs', label: 'Durable Objects διάρκεια (GB-s)', limit: 13_000, dataset: 'durableObjectsPeriodicGroups', fields: 'sum { activeTime } dimensions { date scriptName }', value: (r) => (r.sum.activeTime / 1e6) * 0.125 },
];

const iso = (d) => d.toISOString().slice(0, 10);

// The last DAYS full UTC days before `now`, split into windows of at most 7 days (smaller queries, safer limits).
export function windows(now = new Date(), days = DAYS) {
  const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - 1));
  const out = [];
  for (let i = days - 1; i >= 0; i -= 7) {
    const from = new Date(end); from.setUTCDate(end.getUTCDate() - i);
    const to = new Date(end); to.setUTCDate(end.getUTCDate() - Math.max(i - 6, 0));
    out.push([iso(from), iso(to)]);
  }
  return out;
}

async function query(token, account, m, [from, to]) {
  const q = `query($a:String!,$f:Date!,$t:Date!){viewer{accounts(filter:{accountTag:$a}){rows:${m.dataset}(filter:{date_geq:$f,date_leq:$t},limit:10000){${m.fields}}}}}`;
  const r = await fetch(API, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: q, variables: { a: account, f: from, t: to } }),
    signal: AbortSignal.timeout(20000),
  });
  const b = await r.json().catch(() => null);
  if (!r.ok || !b || b.errors?.length) throw new Error(b?.errors?.[0]?.message || `HTTP ${r.status}`);
  return b.data.viewer.accounts[0]?.rows ?? [];
}

// rows of one metric -> { worst, worstDay, avg, staging (share 0..1 or null), pct, level }
export function summarize(m, rows, days = DAYS) {
  const byDay = {};
  let total = 0, staging = 0, hasScript = false;
  for (const r of rows) {
    const v = m.value(r) || 0;
    byDay[r.dimensions.date] = (byDay[r.dimensions.date] || 0) + v;
    total += v;
    if ('scriptName' in r.dimensions) { hasScript = true; if (r.dimensions.scriptName === STAGING) staging += v; }
  }
  let worst = 0, worstDay = null;
  for (const [d, v] of Object.entries(byDay)) if (v > worst) { worst = v; worstDay = d; }
  const pct = worst / m.limit;
  return { worst, worstDay, avg: total / days, staging: hasScript && total ? staging / total : null, pct, level: pct >= BAD ? 'bad' : pct >= WARN ? 'warn' : 'ok' };
}

const n = (x) => Math.round(x).toLocaleString('el-GR');
const day = (d) => `${+d.slice(8, 10)}/${+d.slice(5, 7)}`;
const ICON = { ok: '🟢', warn: '🟡', bad: '🔴' };

export function line(m, s) {
  if (s.error) return `⚪ ${m.label}: δεν διαβάστηκε (${s.error})`;
  const worst = s.worstDay ? ` στις ${day(s.worstDay)}` : '';
  const stg = s.staging != null && s.staging > 0 ? ` · staging ${Math.round(s.staging * 100)}%` : '';
  return `${ICON[s.level]} ${m.label}: χειρότερη μέρα ${n(s.worst)} από ${n(m.limit)} (${Math.round(s.pct * 100)}%)${worst} · μέσος όρος ${n(s.avg)}/μέρα${stg}`;
}

export function message(results, wins) {
  const lines = METRICS.map((m) => line(m, results[m.id]));
  const levels = METRICS.map((m) => results[m.id].level);
  const head = levels.includes('bad') ? '🔴' : levels.includes('warn') ? '🟡' : '📊';
  const span = `${day(wins[0][0])}–${day(wins.at(-1)[1])}`;
  return [
    `${head} Μηνιαίος έλεγχος δωρεάν ορίων Cloudflare (${span}, production + staging μαζί)`,
    ...lines,
    `Προειδοποίηση από ${WARN * 100}% σε μία μέρα. Τα όρια μηδενίζουν κάθε μέρα στις 00:00 UTC (02:00 ώρα Ελλάδας).`,
  ].join('\n');
}

export async function run({ token, account, now = new Date() }) {
  const wins = windows(now);
  const cache = {};
  const results = {};
  for (const m of METRICS) {
    try {
      // KV metrics share one dataset: read it once.
      cache[m.dataset] ??= (async () => (await Promise.all(wins.map((w) => query(token, account, m, w)))).flat())();
      results[m.id] = summarize(m, await cache[m.dataset]);
    } catch (err) {
      results[m.id] = { error: err?.name === 'TimeoutError' ? 'δεν απάντησε σε 20 δευτερόλεπτα' : String(err?.message || err).slice(0, 120) };
    }
  }
  return { results, wins };
}

async function postSlack(text) {
  const hook = process.env.SLACK_ALERTS_WEBHOOK;
  if (!hook) return console.log('(no SLACK_ALERTS_WEBHOOK: not posted)');
  const r = await fetch(hook, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }), signal: AbortSignal.timeout(15000) }).catch(() => null);
  if (!r?.ok) console.log(`::warning::Slack did not accept the message (${r?.status ?? 'no answer'})`); // never print the hook
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const token = process.env.CLOUDFLARE_USAGE_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !account) {
    console.log('::error::CLOUDFLARE_USAGE_TOKEN or CLOUDFLARE_ACCOUNT_ID is missing (repo secrets).');
    process.exit(1);
  }
  const { results, wins } = await run({ token, account });
  let text = message(results, wins);
  if (process.env.GITHUB_RUN_ID) text += `\n<https://github.com/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}|Λεπτομέρειες>`;
  console.log(text);
  if (!process.argv.includes('--dry')) await postSlack(text);
  // All metrics unreadable means the token or account id is wrong: make the run red so it shows in Actions.
  if (METRICS.every((m) => results[m.id].error)) process.exit(1);
}
