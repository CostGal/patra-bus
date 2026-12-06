// TEL-430: what the private /stats page says when /api/admin/counts does not give the numbers. Its own file, so it never
// clashes with tests/stats-quality.test.mjs. The page's script runs in Node with a tiny stand-in for the DOM, as there.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { STATS_HTML, summarizeCounts } from '../worker/src/admin.js';
import { loginError } from '../worker/src/stats-page.js';

const TOKEN = 'tok-TEL430-do-not-show';

// Logs in with TOKEN; `answer()` plays the server (return a Response, or throw for "no answer").
async function login(answer) {
  const script = STATS_HTML.match(/<script>([\s\S]*)<\/script>/)[1];
  const els = new Map();
  const el = (id) => {
    if (!els.has(id)) {
      const on = {};
      els.set(id, { id, on, hidden: false, textContent: '', innerHTML: '', type: 'password', value: id === 't' ? TOKEN : '',
        clientWidth: 900, dataset: {}, classList: { toggle() {} }, addEventListener(type, fn) { on[type] = fn; }, setAttribute() {}, focus() {} });
    }
    return els.get(id);
  };
  const calls = [];
  const logs = [];
  const say = (...a) => logs.push(a.join(' '));
  const sandbox = {
    document: { getElementById: el, body: el('body'), querySelector: () => null, activeElement: null },
    location: { hash: '', pathname: '/stats' },
    history: { replaceState() {} },
    addEventListener() {},
    console: { log: say, warn: say, error: say, info: say },
    fetch: async (url, opts) => { calls.push({ url, opts }); return answer(); },
    setTimeout, clearTimeout, Intl, Date, Math, Number, String, Object, Array, Set, Map, JSON,
  };
  new Function(...Object.keys(sandbox), script)(...Object.values(sandbox));
  await el('f').on.submit({ preventDefault() {} });
  return { err: el('err').textContent, out: el('out').innerHTML, type: el('t').type, calls, logs };
}

const reply = (body, status) => () => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });

const CASES = [
  ['503 stats_unavailable (no STATS_TOKEN on the server)', reply({ error: 'stats_unavailable' }, 503),
    'Stats are not set up on this server yet (no stats token). Your token was not checked. Ask whoever runs the server to set it up.'],
  ['401 unauthorized', reply({ error: 'unauthorized' }, 401), 'Wrong token. Check it and try again.'],
  ['429 rate_limited', reply({ error: 'rate_limited' }, 429), 'Too many wrong tokens. Wait 10 minutes and try again.'],
  ['500 internal', reply({ error: 'internal', status: 500 }, 500), 'The server had a problem (HTTP 500). Try again in a few minutes.'],
  ['502 that is not JSON (an edge error page)', reply('<html>Bad gateway</html>', 502), 'The server had a problem (HTTP 502). Try again in a few minutes.'],
  ['503 without our error field', reply('Service Unavailable', 503), 'The server had a problem (HTTP 503). Try again in a few minutes.'],
  ['no answer at all (offline, DNS, CORS)', () => { throw new TypeError('Failed to fetch'); }, 'Could not reach the server. Check your connection and try again.'],
  ['404', reply({ error: 'not_found' }, 404), 'Unexpected answer from the server (HTTP 404).'],
  ['200 that is not JSON', reply('<html>login</html>', 200), 'Unexpected answer from the server (HTTP 200).'],
];

for (const [name, answer, want] of CASES) {
  test(`/stats login, ${name}: clear message, no numbers, token never shown`, async () => {
    const r = await login(answer);
    assert.equal(r.err, want);
    assert.equal(r.out, '', 'no numbers drawn');
    assert.ok(!r.err.includes(TOKEN) && !r.out.includes(TOKEN), 'token not on the page');
    assert.ok(!r.logs.join('\n').includes(TOKEN), 'token not logged');
    assert.equal(r.calls.length, 1);
    assert.equal(r.calls[0].url, '/api/admin/counts', 'token never in the URL');
    assert.equal(r.calls[0].opts.headers.Authorization, 'Bearer ' + TOKEN, 'token only in the header');
  });
}

test('loginError reads the error field before the status', () => {
  assert.match(loginError(500, { error: 'stats_unavailable' }), /^Stats are not set up/);
  assert.match(loginError(403, { error: 'unauthorized' }), /^Wrong token/);
  assert.match(loginError(503, null), /^The server had a problem \(HTTP 503\)/);
  assert.match(loginError(0, null), /^Could not reach the server/);
});

test('A good answer still logs in with no message', async () => {
  const rows = [{ day: '2026-10-25', metric: 'open', city: 'patra', n: 5 }];
  const r = await login(reply(summarizeCounts(rows, Date.UTC(2026, 9, 25, 12)), 200));
  assert.equal(r.err, '');
  assert.match(r.out, /data-metric="open"/, 'the numbers are drawn');
  assert.equal(r.type, 'password', 'the token field is hidden again');
});
