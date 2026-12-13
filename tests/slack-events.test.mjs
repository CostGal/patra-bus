import { test } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker/src/index.js';
import {
  classify, handleEvent, peopleToWake, slackSignature, verifySlack, fireRoutine, KOSTAS_SLACK_ID, AMARILDO_SLACK_ID, PEOPLE,
} from '../worker/src/slack-events.js';

const SECRET = 'test-signing-secret';
const K = KOSTAS_SLACK_ID;
const A = AMARILDO_SLACK_ID;
const AMARILDO = PEOPLE.find((p) => p.name === 'amarildo');
const AMARILDO_SECRETS = { ROUTINE_FIRE_URL_AMARILDO: 'https://fire.example/a', ROUTINE_FIRE_TOKEN_AMARILDO: 'ta' };

function kv() {
  const m = new Map();
  return { m, get: async (k) => m.get(k) ?? null, put: async (k, v) => { m.set(k, v); } };
}

function env(extra = {}) {
  return { KV: kv(), SLACK_SIGNING_SECRET: SECRET, ROUTINE_FIRE_URL: 'https://fire.example/x', ROUTINE_FIRE_TOKEN: 't', ...extra };
}

async function slackReq(payload, { ts = Math.floor(Date.now() / 1000), secret = SECRET, headers = {} } = {}) {
  const body = JSON.stringify(payload);
  return new Request('https://w.example/api/slack/events', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Slack-Request-Timestamp': String(ts),
      'X-Slack-Signature': await slackSignature(secret, String(ts), body),
      ...headers,
    },
    body,
  });
}

function ctxCollect() {
  const jobs = [];
  return { jobs, waitUntil: (p) => jobs.push(p) };
}

const msg = (o) => ({ type: 'message', channel: 'C1', user: 'U0OTHER', ts: '100.1', text: 'hi', ...o });

test('classify: tags, replies and what is skipped', () => {
  assert.equal(classify(msg({ text: `<@${K}> look` })), 'tag');
  assert.equal(classify(msg({ thread_ts: '99.0' })), 'reply');
  assert.equal(classify(msg({})), null); // plain channel message
  assert.equal(classify(msg({ user: K, text: `<@${K}>` })), null); // Kostas's own, and Claude's sent as him
  assert.equal(classify(msg({ bot_id: 'B1', text: `<@${K}>` })), null);
  assert.equal(classify(msg({ subtype: 'message_changed', text: `<@${K}>` })), null);
  assert.equal(classify(msg({ subtype: 'thread_broadcast', text: `<@${K}>` })), 'tag');
  assert.equal(classify({ type: 'reaction_added' }), null);
});

test('handleEvent: tag wakes once, cooldown holds the next, replies only in tagged threads', async () => {
  const e = env();
  assert.equal(await handleEvent(e, msg({ text: `<@${K}> PR` })), true);
  assert.equal(await handleEvent(e, msg({ ts: '100.2', text: `<@${K}> again` })), false); // cooldown
  e.KV.m.delete('slack/fire-cooldown');
  assert.equal(await handleEvent(e, msg({ ts: '200.1', thread_ts: '999.0' })), false); // untagged thread
  assert.equal(await handleEvent(e, msg({ ts: '100.3', thread_ts: '100.1' })), true); // reply where he was tagged
  // Only the thread id and the flag are kept: never the text.
  assert.deepEqual([...e.KV.m.keys()].sort(), ['slack/fire-cooldown', 'slack/thread/C1/100.1', 'slack/thread/C1/100.2']);
});

test('signature: good passes, wrong secret or old timestamp fails', async () => {
  const ts = '1700000000';
  const sig = await slackSignature(SECRET, ts, 'body');
  const h = (s, t = ts) => new Headers({ 'X-Slack-Signature': s, 'X-Slack-Request-Timestamp': t });
  assert.equal(await verifySlack(SECRET, h(sig), 'body', 1700000010), true);
  assert.equal(await verifySlack('other', h(sig), 'body', 1700000010), false);
  assert.equal(await verifySlack(SECRET, h(sig), 'body', 1700000000 + 600), false);
});

test('route: 503 without secrets, 401 on bad signature, answers url_verification', async () => {
  const ctx = ctxCollect();
  let res = await worker.fetch(await slackReq({ type: 'url_verification', challenge: 'c' }), { KV: kv() }, ctx);
  assert.equal(res.status, 503);
  res = await worker.fetch(await slackReq({ type: 'url_verification', challenge: 'c' }, { secret: 'wrong' }), env(), ctx);
  assert.equal(res.status, 401);
  res = await worker.fetch(await slackReq({ type: 'url_verification', challenge: 'abc' }), env(), ctx);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { challenge: 'abc' });
});

test('route: a tag answers 204 at once and fires the routine with no Slack text', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => { calls.push({ url, init }); return new Response('{}'); });
  const ctx = ctxCollect();
  const res = await worker.fetch(await slackReq({ type: 'event_callback', event: msg({ text: `<@${K}> secret words` }) }), env(), ctx);
  assert.equal(res.status, 204);
  await Promise.all(ctx.jobs);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://fire.example/x');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer t');
  assert.ok(!calls[0].init.body.includes('secret words'));
});

test('route: Slack retries do nothing', async () => {
  const ctx = ctxCollect();
  const res = await worker.fetch(
    await slackReq({ type: 'event_callback', event: msg({ text: `<@${K}>` }) }, { headers: { 'X-Slack-Retry-Num': '1' } }),
    env(), ctx,
  );
  assert.equal(res.status, 204);
  assert.equal(ctx.jobs.length, 0);
});

test('fireRoutine: returns the status', async () => {
  assert.equal(await fireRoutine(env(), async () => new Response('', { status: 429 })), 429);
});

// TEL-484: Amarildo's Slack check.

const names = (people) => people.map((p) => p.name);

test('amarildo: a tag wakes him, not Kostas', async () => {
  const e = env(AMARILDO_SECRETS);
  assert.deepEqual(names(await peopleToWake(e, msg({ text: `<@${A}> look` }))), ['amarildo']);
  assert.ok(e.KV.m.has('slack/amarildo/thread/C1/100.1'));
  assert.ok(!e.KV.m.has('slack/thread/C1/100.1'));
});

test('amarildo: a reply in a thread he was tagged in wakes him; an unknown thread does not', async () => {
  const e = env(AMARILDO_SECRETS);
  await peopleToWake(e, msg({ text: `<@${A}> look` }));
  e.KV.m.delete('slack/amarildo/fire-cooldown');
  assert.deepEqual(names(await peopleToWake(e, msg({ ts: '300.1', thread_ts: '999.0' }))), []);
  assert.deepEqual(names(await peopleToWake(e, msg({ ts: '100.5', thread_ts: '100.1' }))), ['amarildo']);
});

test('amarildo: his own message never wakes him but marks the thread, so replies there do', async () => {
  const e = env(AMARILDO_SECRETS);
  assert.equal(classify(msg({ user: A, text: `<@${A}>` }), AMARILDO), 'own');
  assert.deepEqual(names(await peopleToWake(e, msg({ user: A, ts: '400.1' }))), []);
  assert.deepEqual([...e.KV.m.keys()], ['slack/amarildo/thread/C1/400.1']); // no cooldown, nothing else
  assert.deepEqual(names(await peopleToWake(e, msg({ user: A, ts: '400.2', thread_ts: '400.1' }))), []); // his own reply
  assert.deepEqual(names(await peopleToWake(e, msg({ ts: '400.3', thread_ts: '400.1' }))), ['amarildo']);
});

test('amarildo: a Kostas message in his thread wakes Amarildo, not Kostas', async () => {
  const e = env(AMARILDO_SECRETS);
  await peopleToWake(e, msg({ user: A, ts: '500.1' }));
  assert.deepEqual(names(await peopleToWake(e, msg({ user: K, ts: '500.2', thread_ts: '500.1' }))), ['amarildo']);
  assert.ok(!e.KV.m.has('slack/fire-cooldown'));
  // Kostas tagging Amarildo wakes Amarildo too; Kostas's own thread is still never marked.
  assert.equal(classify(msg({ user: K, text: `<@${A}>` }), AMARILDO), 'tag');
  assert.equal(classify(msg({ user: K, text: `<@${K}>` })), null);
});

test('amarildo: a tag of both wakes both, with separate cooldowns', async () => {
  const e = env(AMARILDO_SECRETS);
  assert.deepEqual(names(await peopleToWake(e, msg({ text: `<@${K}> <@${A}>` }))), ['kostas', 'amarildo']);
  // Kostas's cooldown ends; Amarildo's still holds.
  e.KV.m.delete('slack/fire-cooldown');
  assert.deepEqual(names(await peopleToWake(e, msg({ ts: '100.2', text: `<@${K}> <@${A}>` }))), ['kostas']);
  // Amarildo's ends; Kostas's (just set) holds.
  e.KV.m.delete('slack/amarildo/fire-cooldown');
  assert.deepEqual(names(await peopleToWake(e, msg({ ts: '100.3', text: `<@${K}> <@${A}>` }))), ['amarildo']);
  assert.equal(await handleEvent(e, msg({ ts: '100.4', text: `<@${A}>` }), AMARILDO), false); // his cooldown
});

test('amarildo: without his secrets he is never woken and Kostas works as before', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => { calls.push({ url, init }); return new Response('{}'); });
  const e = env();
  const ctx = ctxCollect();
  const res = await worker.fetch(await slackReq({ type: 'event_callback', event: msg({ text: `<@${K}> <@${A}>` }) }), e, ctx);
  assert.equal(res.status, 204);
  await Promise.all(ctx.jobs);
  assert.deepEqual(calls.map((c) => c.url), ['https://fire.example/x']);
  assert.ok(![...e.KV.m.keys()].some((k) => k.startsWith('slack/amarildo/')));
  // His secrets alone do not open the route: Kostas's are still needed.
  const r2 = await worker.fetch(await slackReq({ type: 'url_verification', challenge: 'c' }), { KV: kv(), SLACK_SIGNING_SECRET: SECRET, ...AMARILDO_SECRETS }, ctx);
  assert.equal(r2.status, 503);
});

test('route: a tag of Amarildo fires his routine with his token and no Slack text', async (t) => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => { calls.push({ url, init }); return new Response('{}'); });
  const ctx = ctxCollect();
  const res = await worker.fetch(await slackReq({ type: 'event_callback', event: msg({ user: K, text: `<@${A}> secret words` }) }), env(AMARILDO_SECRETS), ctx);
  assert.equal(res.status, 204);
  await Promise.all(ctx.jobs);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://fire.example/a');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer ta');
  assert.ok(!calls[0].init.body.includes('secret words'));
  assert.equal(JSON.parse(calls[0].init.body).text, 'Woken by Slack (TEL-484): a new message for Amarildo. Run the Slack check now.');
});
