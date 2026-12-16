// TEL-488: shared by the Web Push tests: the RFC 8291 example keys and the browser's side of RFC 8291 (decrypt).
import assert from 'node:assert/strict';
import { b64uDecode, b64uEncode } from '../worker/src/webpush.js';

const subtle = crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

// RFC 8291 Appendix A: the published example. Keys and salt are fixed there, so the output must match byte for byte.
export const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  uaPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
};

export const jwk = (d, pub) => ({
  kty: 'EC', crv: 'P-256', d, x: b64uEncode(b64uDecode(pub).slice(1, 33)), y: b64uEncode(b64uDecode(pub).slice(33)),
});
export const importEcdh = (d, pub) => subtle.importKey('jwk', jwk(d, pub), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);

export const ENDPOINT = 'https://fcm.googleapis.com/fcm/send/abc:def';
export const subOf = (p256dh, auth, endpoint = ENDPOINT) => ({ endpoint, keys: { p256dh, auth } });

// The browser's side of RFC 8291, written here from the RFC, to read back what the worker sent.
export async function decrypt(body, uaPrivate, uaPublic, auth) {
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
