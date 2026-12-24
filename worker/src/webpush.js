// TEL-488 (TEL-449): Web Push from the worker, built from zero with WebCrypto only (no library).
// - encryptPayload(): the message body, encrypted for one subscription (RFC 8291, `aes128gcm` from RFC 8188).
// - vapidAuth(): the `Authorization: vapid …` header that proves the message comes from us (RFC 8292, ES256 JWT).
// - validSubscription(): what the app may send as a subscription; the endpoint must be a known push service.
// - sendPush(): one POST to the push service. Says only whether it was accepted and whether the subscription is gone.
// Nothing here logs or stores anything (CLAUDE.md rule 4, Push). The keys come from the secrets VAPID_PUBLIC_KEY and
// VAPID_PRIVATE_KEY and the var VAPID_SUBJECT (docs/WORKER.md §10); without them vapidKeys() gives null and the push
// routes answer 503.
import { UPSTREAM_TIMEOUT_MS } from './constants.js';

const enc = new TextEncoder();
const subtle = () => crypto.subtle;

export function b64uDecode(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*={0,2}$/.test(s)) return null;
  const b64 = s.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/');
  try {
    const bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export function b64uEncode(bytes) {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (const b of u) bin += String.fromCharCode(b);
  return btoa(bin).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
}

const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
};

// A P-256 public key in the uncompressed form push uses: 0x04, then x and y (32 bytes each).
const isPoint = (u) => u instanceof Uint8Array && u.length === 65 && u[0] === 4;

// A private key (32 bytes) with its public point, as a JWK, the one form WebCrypto imports both from.
const jwkOf = (d, pub) => ({
  kty: 'EC', crv: 'P-256', ext: false,
  d: b64uEncode(d), x: b64uEncode(pub.slice(1, 33)), y: b64uEncode(pub.slice(33, 65)),
});

// Push services we send to. Anything else is refused, so a crafted subscription cannot make the worker POST to an
// address of someone's choosing. Exact hosts, or any host under the suffixes (Apple and Microsoft use several).
const PUSH_HOSTS = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'web.push.apple.com'];
const PUSH_SUFFIXES = ['.push.apple.com', '.notify.windows.com', '.push.services.mozilla.com'];
export const MAX_ENDPOINT = 1024;

export function pushHostAllowed(host) {
  return PUSH_HOSTS.includes(host) || PUSH_SUFFIXES.some((s) => host.endsWith(s) && host.length > s.length);
}

// {endpoint, keys: {p256dh, auth}} as PushSubscription.toJSON() gives it. Returns the clean copy (only these three
// fields; expirationTime and anything else are dropped) or null.
export function validSubscription(sub) {
  if (!sub || typeof sub !== 'object') return null;
  const { endpoint, keys } = sub;
  if (typeof endpoint !== 'string' || endpoint.length > MAX_ENDPOINT) return null;
  let url;
  try {
    url = new URL(endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !pushHostAllowed(url.hostname)) return null;
  if (!keys || typeof keys !== 'object') return null;
  const p256dh = b64uDecode(keys.p256dh);
  const auth = b64uDecode(keys.auth);
  if (!isPoint(p256dh) || !auth || auth.length !== 16) return null;
  return { endpoint: url.href, keys: { p256dh: keys.p256dh, auth: keys.auth } };
}

// Largest plaintext in one 4096-byte record: 4096 - 86 (header with a 65-byte key id) - 16 (tag) - 1 (delimiter).
export const MAX_PLAINTEXT = 3993;
const RS = 4096;

async function hkdf(salt, ikm, info, bytes) {
  const key = await subtle().importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await subtle().deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

// RFC 8291 §3.4 and RFC 8188 §2: one record, no padding. `plaintext` is a string or bytes. `opts.salt` and
// `opts.local` ({privateKey: CryptoKey, publicKey: 65 bytes}) are for the RFC test vector only; normally both are new
// for every message.
export async function encryptPayload(sub, plaintext, opts = {}) {
  const data = typeof plaintext === 'string' ? enc.encode(plaintext) : plaintext;
  if (data.length > MAX_PLAINTEXT) throw new Error('payload too large');
  const uaPublic = b64uDecode(sub.keys.p256dh);
  const authSecret = b64uDecode(sub.keys.auth);
  if (!isPoint(uaPublic) || !authSecret || authSecret.length !== 16) throw new Error('bad subscription keys');

  let local = opts.local;
  if (!local) {
    const pair = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    local = { privateKey: pair.privateKey, publicKey: new Uint8Array(await subtle().exportKey('raw', pair.publicKey)) };
  }
  const salt = opts.salt || crypto.getRandomValues(new Uint8Array(16));

  const uaKey = await subtle().importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const ecdh = new Uint8Array(await subtle().deriveBits({ name: 'ECDH', public: uaKey }, local.privateKey, 256));
  const keyInfo = concat(enc.encode('WebPush: info\0'), uaPublic, local.publicKey);
  const ikm = await hkdf(authSecret, ecdh, keyInfo, 32);
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  const aes = await subtle().importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const padded = concat(data, Uint8Array.of(2)); // 0x02: last record, no padding after it
  const cipher = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv: nonce }, aes, padded));

  const header = new Uint8Array(21);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RS);
  header[20] = local.publicKey.length;
  return concat(header, local.publicKey, cipher);
}

// The VAPID key pair from the secrets, or null when either is missing or malformed (the push routes then answer 503).
// VAPID_PUBLIC_KEY: 65 bytes, base64url; VAPID_PRIVATE_KEY: 32 bytes, base64url (what `web-push generate-vapid-keys`
// prints). Imported once per isolate and secret pair.
let vapidMemo = { pub: null, priv: null, keys: null };
export async function vapidKeys(env) {
  const pubText = env?.VAPID_PUBLIC_KEY;
  const privText = env?.VAPID_PRIVATE_KEY;
  if (!pubText || !privText) return null;
  if (vapidMemo.pub === pubText && vapidMemo.priv === privText) return vapidMemo.keys;
  const pub = b64uDecode(pubText);
  const d = b64uDecode(privText);
  let keys = null;
  if (isPoint(pub) && d && d.length === 32) {
    try {
      const privateKey = await subtle().importKey('jwk', jwkOf(d, pub), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
      keys = { publicKey: b64uEncode(pub), privateKey };
    } catch {
      keys = null;
    }
  }
  vapidMemo = { pub: pubText, priv: privText, keys };
  return keys;
}

// How long a VAPID token is valid. RFC 8292 allows up to 24 h; Apple refuses more than 1 h, so 1 h for everyone.
export const VAPID_TTL_S = 60 * 60;

// `Authorization` header for one push service (the JWT's `aud` is the endpoint's origin). `subject` is the var
// VAPID_SUBJECT: the app's https URL, never an email (no personal data in the token).
export async function vapidAuth(endpoint, keys, subject, now = Date.now()) {
  const header = b64uEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + VAPID_TTL_S, sub: subject };
  const body = b64uEncode(enc.encode(JSON.stringify(claims)));
  const unsigned = `${header}.${body}`;
  // WebCrypto gives ECDSA as r||s (64 bytes), which is the JWS ES256 form.
  const sig = await subtle().sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.privateKey, enc.encode(unsigned));
  return `vapid t=${unsigned}.${b64uEncode(sig)}, k=${keys.publicKey}`;
}

// One message to one subscription. `ttl` (seconds) is how long the push service keeps it for a phone that is offline:
// short, because a late «the bus is in 5 minutes» is wrong. Returns {ok, gone, status}: `gone` means the
// subscription no longer exists (404/410) and must be deleted. Network errors and timeouts are {ok: false}.
export async function sendPush(sub, payload, keys, subject, { ttl = 120, now = Date.now(), fetcher = fetch } = {}) {
  const body = await encryptPayload(sub, typeof payload === 'string' ? payload : JSON.stringify(payload));
  let res;
  try {
    res = await fetcher(sub.endpoint, {
      method: 'POST',
      headers: {
        Authorization: await vapidAuth(sub.endpoint, keys, subject, now),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(ttl),
        Urgency: 'high',
      },
      body,
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    });
  } catch {
    return { ok: false, gone: false, status: 0 };
  }
  return { ok: res.ok, gone: res.status === 404 || res.status === 410, status: res.status };
}
