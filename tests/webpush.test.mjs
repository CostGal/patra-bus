// TEL-488: Web Push encryption (RFC 8291) and VAPID (RFC 8292) in worker/src/webpush.js.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  b64uDecode, b64uEncode, encryptPayload, vapidKeys, vapidAuth, validSubscription, pushHostAllowed, sendPush,
  MAX_PLAINTEXT, VAPID_TTL_S,
} from '../worker/src/webpush.js';

const subtle = crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

// RFC 8291 Appendix A: the published example. Keys and salt are fixed there, so the output must match byte for byte.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

const jwk = (d, pub) => ({
  kty: 'EC', crv: 'P-256', d, x: b64uEncode(b64uDecode(pub).slice(1, 33)), y: b64uEncode(b64uDecode(pub).slice(33)),
});
const importEcdh = (d, pub) => subtle.importKey('jwk', jwk(d, pub), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);

const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc:def';
const subOf = (p256dh, auth, endpoint = ENDPOINT) => ({ endpoint, keys: { p256dh, auth } });

// The browser's side of RFC 8291, written here from the RFC, to read back what the worker sent.
async function decrypt(body, uaPrivate, uaPublic, auth) {
  const salt = body.slice(0, 16);
  const rs = new DataView(body.buffer, body.byteOffset).getUint32(16);
  const idlen = body[20];
  const asPublic = body.slice(21, 21 + idlen);
  const cipher = body.slice(21 + idlen);
  assert.equal(rs, 4096);
  const priv = await importEcdh(uaPrivate, uaPublic);
  const asKey = await subtle.importKey('raw', asPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: asKey }, priv, 256));
  const h = async (s, k, info, n) => new Uint8Array(await subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: s, info }, await subtle.importKey('raw', k, 'HKDF', false, ['deriveBits']), n * 8));
  const info = new Uint8Array([...enc.encode('WebPush: info\0'), ...b64uDecode(uaPublic), ...asPublic]);
  const ikm = await h(b64uDecode(auth), ecdh, info, 32);
  const cek = await h(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await h(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await subtle.importKey('raw', cek, 'AES-GCM', false, ['decrypt']);
  const padded = new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, cipher));
  assert.equal(padded[padded.length - 1], 2, 'last record delimiter');
  return dec.decode(padded.slice(0, -1));
}

test('encryptPayload: RFC 8291 Appendix A, byte for byte', async () => {
  const local = { privateKey: await importEcdh(RFC.asPrivate, RFC.asPublic), publicKey: b64uDecode(RFC.asPublic) };
  const body = await encryptPayload(subOf(RFC.uaPublic, RFC.auth), RFC.plaintext, { local, salt: b64uDecode(RFC.salt) });
  assert.equal(b64uEncode(body), RFC.body);
});

test('encryptPayload: a new key and salt every time, and the browser side reads it back', async () => {
  const sub = subOf(RFC.uaPublic, RFC.auth);
  const msg = JSON.stringify({ kind: 'reminder', id: 'patra.x', minutes: 5, live: true });
  const a = await encryptPayload(sub, msg);
  const b = await encryptPayload(sub, msg);
  assert.notEqual(b64uEncode(a), b64uEncode(b));
  assert.notDeepEqual(a.slice(0, 16), b.slice(0, 16), 'salt');
  assert.equal(await decrypt(a, RFC.uaPrivate, RFC.uaPublic, RFC.auth), msg);
  assert.equal(await decrypt(b, RFC.uaPrivate, RFC.uaPublic, RFC.auth), msg);
});

test('encryptPayload: refuses a payload over one record and bad keys', async () => {
  const sub = subOf(RFC.uaPublic, RFC.auth);
  await assert.rejects(encryptPayload(sub, 'x'.repeat(MAX_PLAINTEXT + 1)), /too large/);
  await encryptPayload(sub, 'x'.repeat(MAX_PLAINTEXT));
  await assert.rejects(encryptPayload(subOf(RFC.uaPublic, 'AAAA'), 'x'), /bad subscription/);
});

// A VAPID pair made here (never a real one: CLAUDE.md rule 7).
async function makeVapid() {
  const pair = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pub = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  const { d } = await subtle.exportKey('jwk', pair.privateKey);
  return { env: { VAPID_PUBLIC_KEY: b64uEncode(pub), VAPID_PRIVATE_KEY: d }, verifyKey: pair.publicKey };
}

test('vapidKeys: null without either secret or with malformed ones', async () => {
  const { env } = await makeVapid();
  assert.equal(await vapidKeys({}), null);
  assert.equal(await vapidKeys(undefined), null);
  assert.equal(await vapidKeys({ VAPID_PUBLIC_KEY: env.VAPID_PUBLIC_KEY }), null);
  assert.equal(await vapidKeys({ VAPID_PRIVATE_KEY: env.VAPID_PRIVATE_KEY }), null);
  assert.equal(await vapidKeys({ ...env, VAPID_PRIVATE_KEY: 'AAAA' }), null);
  assert.equal(await vapidKeys({ ...env, VAPID_PUBLIC_KEY: 'not base64!' }), null);
  const keys = await vapidKeys(env);
  assert.equal(keys.publicKey, env.VAPID_PUBLIC_KEY);
});

test('vapidAuth: an ES256 JWT for the endpoint origin, valid 1 h, signed by the private key', async () => {
  const { env, verifyKey } = await makeVapid();
  const keys = await vapidKeys(env);
  const now = Date.UTC(2026, 11, 16, 12);
  const header = await vapidAuth('https://web.push.apple.com/QGuQ/abc', keys, 'https://costgal.github.io/patra-bus/', now);
  const m = header.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.ok(m, header);
  assert.equal(m[2], env.VAPID_PUBLIC_KEY);
  const [h, c, s] = m[1].split('.');
  assert.deepEqual(JSON.parse(dec.decode(b64uDecode(h))), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(dec.decode(b64uDecode(c))), {
    aud: 'https://web.push.apple.com', exp: now / 1000 + VAPID_TTL_S, sub: 'https://costgal.github.io/patra-bus/',
  });
  const ok = await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verifyKey, b64uDecode(s), enc.encode(`${h}.${c}`));
  assert.ok(ok, 'signature');
});

test('pushHostAllowed: the known push services only', () => {
  for (const h of ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com', 'api.push.apple.com', 'wns2-db5p.notify.windows.com']) {
    assert.ok(pushHostAllowed(h), h);
  }
  for (const h of ['push.apple.com.evil.com', 'evilpush.apple.com', '.push.apple.com', 'notify.windows.com', 'googleapis.com', 'localhost', '127.0.0.1', 'api.projectcodehq.com']) {
    assert.ok(!pushHostAllowed(h), h);
  }
});

test('validSubscription: keeps endpoint and keys only, refuses anything off the list', () => {
  const good = { endpoint: ENDPOINT, expirationTime: null, keys: { p256dh: RFC.uaPublic, auth: RFC.auth }, extra: 1 };
  assert.deepEqual(validSubscription(good), { endpoint: ENDPOINT, keys: { p256dh: RFC.uaPublic, auth: RFC.auth } });
  const bad = [
    null, 'x', {},
    { ...good, endpoint: 'http://fcm.googleapis.com/fcm/send/x' },
    { ...good, endpoint: 'https://fcm.googleapis.com:8443/x' },
    { ...good, endpoint: 'https://user:pw@fcm.googleapis.com/x' },
    { ...good, endpoint: 'https://example.com/push' },
    { ...good, endpoint: 'https://169.254.169.254/latest' },
    { ...good, endpoint: `https://fcm.googleapis.com/${'a'.repeat(1100)}` },
    { ...good, endpoint: 'not a url' },
    { ...good, keys: undefined },
    { ...good, keys: { p256dh: RFC.uaPublic } },
    { ...good, keys: { p256dh: RFC.uaPublic, auth: 'AAAA' } },
    { ...good, keys: { p256dh: RFC.auth, auth: RFC.auth } },
    { ...good, keys: { p256dh: 12, auth: RFC.auth } },
  ];
  for (const b of bad) assert.equal(validSubscription(b), null, JSON.stringify(b)?.slice(0, 80));
});

test('sendPush: one encrypted POST with VAPID, TTL and urgency; 404/410 mean the subscription is gone', async () => {
  const { env } = await makeVapid();
  const keys = await vapidKeys(env);
  const sub = subOf(RFC.uaPublic, RFC.auth);
  const calls = [];
  const fetcher = (status) => async (url, init) => { calls.push({ url, init }); return new Response(null, { status }); };

  const r = await sendPush(sub, { kind: 'reminder', minutes: 5 }, keys, 'https://costgal.github.io/patra-bus/', { fetcher: fetcher(201), ttl: 90 });
  assert.deepEqual(r, { ok: true, gone: false, status: 201 });
  const { url, init } = calls[0];
  assert.equal(url, ENDPOINT);
  assert.equal(init.method, 'POST');
  assert.equal(init.headers['Content-Encoding'], 'aes128gcm');
  assert.equal(init.headers.TTL, '90');
  assert.equal(init.headers.Urgency, 'high');
  assert.match(init.headers.Authorization, /^vapid t=[\w-]+\.[\w-]+\.[\w-]+, k=[\w-]+$/);
  assert.deepEqual(JSON.parse(await decrypt(init.body, RFC.uaPrivate, RFC.uaPublic, RFC.auth)), { kind: 'reminder', minutes: 5 });

  assert.deepEqual(await sendPush(sub, 'x', keys, 's', { fetcher: fetcher(410) }), { ok: false, gone: true, status: 410 });
  assert.deepEqual(await sendPush(sub, 'x', keys, 's', { fetcher: fetcher(404) }), { ok: false, gone: true, status: 404 });
  assert.deepEqual(await sendPush(sub, 'x', keys, 's', { fetcher: fetcher(429) }), { ok: false, gone: false, status: 429 });
  const down = async () => { throw new TypeError('network'); };
  assert.deepEqual(await sendPush(sub, 'x', keys, 's', { fetcher: down }), { ok: false, gone: false, status: 0 });
});
