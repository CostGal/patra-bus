// TEL-480 / TEL-484: Slack Events → wake a person's Slack check (a Claude Code routine) as soon as a message is for them.
//
// Slack POSTs every message event of the channels the «Telematica Bot» is in. This route:
//   1. checks Slack's signature (secret SLACK_SIGNING_SECRET), and answers Slack's one-time url_verification;
//   2. for each person in PEOPLE, keeps only human messages NOT sent by that person that tag them, or that reply in a
//      thread where they were tagged (or, with ownThreads, where they wrote);
//   3. fires that person's routine (their own two secrets) at most once a minute, with their own cooldown.
// It never stores or forwards the message text: KV keeps only a thread's timestamp (7 days) and the cooldown flag.
// The routine reads Slack itself. Without SLACK_SIGNING_SECRET and Kostas's two secrets the route answers 503 and does
// nothing; a person without their two secrets is simply never woken.

export const KOSTAS_SLACK_ID = 'U0AE6A2EWN8';
export const AMARILDO_SLACK_ID = 'U0ADZ9QM7PF';

// One entry per person whose Slack check this route wakes. Kostas's KV keys are the TEL-480 ones, unchanged.
export const PEOPLE = [
  {
    name: 'kostas',
    id: KOSTAS_SLACK_ID,
    urlVar: 'ROUTINE_FIRE_URL',
    tokenVar: 'ROUTINE_FIRE_TOKEN',
    threadPrefix: 'slack/thread/',
    cooldownKey: 'slack/fire-cooldown',
    ownThreads: false,
    text: 'Woken by Slack (TEL-480): a new message for Kostas. Run the Slack check now.',
  },
  {
    name: 'amarildo',
    id: AMARILDO_SLACK_ID,
    urlVar: 'ROUTINE_FIRE_URL_AMARILDO',
    tokenVar: 'ROUTINE_FIRE_TOKEN_AMARILDO',
    threadPrefix: 'slack/amarildo/thread/',
    cooldownKey: 'slack/amarildo/fire-cooldown',
    // His own messages (and his Claude's, sent as him) mark their thread, so replies there wake him.
    ownThreads: true,
    text: 'Woken by Slack (TEL-484): a new message for Amarildo. Run the Slack check now.',
  },
];
const KOSTAS = PEOPLE[0];

const hasSecrets = (env, person) => Boolean(env[person.urlVar] && env[person.tokenVar]);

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

// What a message event means for one person: 'tag' (tags them), 'reply' (a reply in some thread), 'own' (their own
// message, only with ownThreads: marks the thread, never wakes), or null (ignore).
export function classify(event, person = KOSTAS) {
  if (!event || event.type !== 'message') return null;
  // Edits, deletes, joins, bots and feeds are skipped; a reply also sent to the channel and a message with a file are not.
  if (event.bot_id || (event.subtype && !HUMAN_SUBTYPES.has(event.subtype))) return null;
  if (!event.user) return null;
  // The person's own message (and their Claude's, sent as them) never wakes them. Anyone else's can.
  if (event.user === person.id) return person.ownThreads ? 'own' : null;
  if (String(event.text || '').includes(`<@${person.id}>`)) return 'tag';
  if (event.thread_ts && event.thread_ts !== event.ts) return 'reply';
  return null;
}

const threadKey = (person, event) => `${person.threadPrefix}${event.channel}/${event.thread_ts || event.ts}`;

// Returns true when it decided to wake this person's routine.
export async function handleEvent(env, event, person = KOSTAS) {
  const kind = classify(event, person);
  if (!kind) return false;
  if (kind === 'tag' || kind === 'own') {
    await env.KV.put(threadKey(person, event), '1', { expirationTtl: THREAD_TTL_S });
    if (kind === 'own') return false;
  } else if (!(await env.KV.get(threadKey(person, event)))) {
    return false; // a reply in a thread this person was never tagged (or wrote) in
  }
  if (await env.KV.get(person.cooldownKey)) return false;
  await env.KV.put(person.cooldownKey, '1', { expirationTtl: FIRE_COOLDOWN_S });
  return true;
}

// Every person with both secrets set whose routine this event should wake.
export async function peopleToWake(env, event) {
  const wake = [];
  for (const person of PEOPLE) {
    if (hasSecrets(env, person) && (await handleEvent(env, event, person))) wake.push(person);
  }
  return wake;
}

export async function fireRoutine(env, fetchFn = fetch, person = KOSTAS) {
  const res = await fetchFn(env[person.urlVar], {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env[person.tokenVar]}`,
      'anthropic-version': '2026-10-21',
      'Content-Type': 'application/json',
    },
    // No Slack content: only a hint that this run was started by a message, not by the clock.
    body: JSON.stringify({ text: person.text }),
  });
  if (!res.ok) console.log(`slack-events: routine fire (${person.name}) answered ${res.status}`);
  return res.status;
}

export async function slackEventsRoute(request, env, ctx) {
  if (request.method !== 'POST') return new Response('not found', { status: 404 });
  if (!env.SLACK_SIGNING_SECRET || !hasSecrets(env, KOSTAS)) {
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
      peopleToWake(env, payload.event)
        .then((wake) => Promise.all(wake.map((person) => fireRoutine(env, fetch, person))))
        .catch((err) => console.log(`slack-events: ${err.message}`)),
    );
  }
  return new Response(null, { status: 204 });
}
