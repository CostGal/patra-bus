// TEL-480: Slack Events → wake Kostas's Slack check (a Claude Code routine) as soon as a message is for him.
//
// Slack POSTs every message event of the channels the «Telematica Bot» is in. This route:
//   1. checks Slack's signature (secret SLACK_SIGNING_SECRET), and answers Slack's one-time url_verification;
//   2. keeps only human messages NOT sent by Kostas that tag Kostas, or that reply in a thread where he was tagged;
//   3. fires the routine (secrets ROUTINE_FIRE_URL + ROUTINE_FIRE_TOKEN) at most once a minute.
// It never stores or forwards the message text: KV keeps only a thread's timestamp (7 days) and the cooldown flag.
// The routine reads Slack itself. Without the secrets the route answers 503 and does nothing.

export const KOSTAS_SLACK_ID = 'U0AE6A2EWN8';
// One wake per minute at most (KV's shortest TTL): a burst of messages becomes one run, which reads every message
// since its last check. Well under the routine's limit of 30 fires an hour.
export const FIRE_COOLDOWN_S = 60;
const HUMAN_SUBTYPES = new Set(['thread_broadcast', 'file_share']);
const THREAD_TTL_S = 7 * 24 * 3600;
const MAX_SKEW_S = 5 * 60; // Slack's own replay window
const MAX_BODY = 64 * 1024;

const te = new TextEncoder();

function hex(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Constant-time compare of two strings of the same length.
function sameString(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function slackSignature(secret, ts, body) {
  const key = await crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return `v0=${hex(await crypto.subtle.sign('HMAC', key, te.encode(`v0:${ts}:${body}`)))}`;
}

export async function verifySlack(secret, headers, body, nowS = Math.floor(Date.now() / 1000)) {
  const ts = headers.get('X-Slack-Request-Timestamp') || '';
  const sig = headers.get('X-Slack-Signature') || '';
  if (!/^\d+$/.test(ts) || Math.abs(nowS - Number(ts)) > MAX_SKEW_S) return false;
  return sameString(await slackSignature(secret, ts, body), sig);
}

// What a message event means for Kostas: 'tag' (tags him), 'reply' (a reply in some thread), or null (ignore).
export function classify(event) {
  if (!event || event.type !== 'message') return null;
  // Edits, deletes, joins, bots and feeds are skipped; a reply also sent to the channel and a message with a file are not.
  if (event.bot_id || (event.subtype && !HUMAN_SUBTYPES.has(event.subtype))) return null;
  if (!event.user || event.user === KOSTAS_SLACK_ID) return null; // Kostas's own (and Claude's, sent as him)
  if (String(event.text || '').includes(`<@${KOSTAS_SLACK_ID}>`)) return 'tag';
  if (event.thread_ts && event.thread_ts !== event.ts) return 'reply';
  return null;
}

const threadKey = (event) => `slack/thread/${event.channel}/${event.thread_ts || event.ts}`;

// Returns true when it decided to wake the routine.
export async function handleEvent(env, event) {
  const kind = classify(event);
  if (!kind) return false;
  if (kind === 'tag') {
    await env.KV.put(threadKey(event), '1', { expirationTtl: THREAD_TTL_S });
  } else if (!(await env.KV.get(threadKey(event)))) {
    return false; // a reply in a thread Kostas was never tagged in
  }
  if (await env.KV.get('slack/fire-cooldown')) return false;
  await env.KV.put('slack/fire-cooldown', '1', { expirationTtl: FIRE_COOLDOWN_S });
  return true;
}

export async function fireRoutine(env, fetchFn = fetch) {
  const res = await fetchFn(env.ROUTINE_FIRE_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.ROUTINE_FIRE_TOKEN}`,
      'anthropic-version': '2026-10-21',
      'Content-Type': 'application/json',
    },
    // No Slack content: only a hint that this run was started by a message, not by the clock.
    body: JSON.stringify({ text: 'Woken by Slack (TEL-480): a new message for Kostas. Run the Slack check now.' }),
  });
  if (!res.ok) console.log(`slack-events: routine fire answered ${res.status}`);
  return res.status;
}

export async function slackEventsRoute(request, env, ctx) {
  if (request.method !== 'POST') return new Response('not found', { status: 404 });
  if (!env.SLACK_SIGNING_SECRET || !env.ROUTINE_FIRE_URL || !env.ROUTINE_FIRE_TOKEN) {
    return new Response('unavailable', { status: 503 });
  }
  const body = await request.text();
  if (body.length > MAX_BODY) return new Response('too large', { status: 413 });
  if (!(await verifySlack(env.SLACK_SIGNING_SECRET, request.headers, body))) {
    return new Response('bad signature', { status: 401 });
  }
  let payload;
  try {
    payload = JSON.parse(body);
  } catch {
    return new Response('bad json', { status: 400 });
  }
  if (payload.type === 'url_verification') {
    return new Response(JSON.stringify({ challenge: String(payload.challenge || '') }), {
      headers: { 'Content-Type': 'application/json' },
    });
  }
  // Slack retries when we are slow; the first delivery already did the work.
  if (request.headers.get('X-Slack-Retry-Num')) return new Response(null, { status: 204 });
  if (payload.type === 'event_callback') {
    // Answer Slack at once (it wants a reply within 3 s); the KV work and the fire run after.
    ctx.waitUntil(
      handleEvent(env, payload.event)
        .then((wake) => (wake ? fireRoutine(env) : null))
        .catch((err) => console.log(`slack-events: ${err.message}`)),
    );
  }
  return new Response(null, { status: 204 });
}
