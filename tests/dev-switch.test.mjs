// The branch picker of the dev site: dev-site/switcher.js (Cloudflare) and web/js/dev-switch.js (the panel).
import test from 'node:test';
import assert from 'node:assert/strict';
import { handle, slugOf } from '../dev-site/switcher.js';
import { isDevSite, slugAt, branchUrl, loadList, splitTitle } from '../web/js/dev-switch.js';

const HOST = 'https://dev-patra-bus-dev.patra-bus.workers.dev';
const get = (path, fetchFn, init, now) => handle(new Request(HOST + path, init), fetchFn, now);
const never = () => assert.fail('no request expected');

test('a branch name becomes its preview alias, with a hash when too long', async () => {
  assert.equal(await slugOf('claude/TEL-501-ask-stats'), 'claude-tel-501-ask-stats');
  const long = await slugOf('claude/TEL-999-' + 'very-long-name-'.repeat(5));
  assert.match(long, /^claude-tel-999-.*-[0-9a-f]{4}$/);
  assert.ok(`${long}-patra-bus-dev`.length <= 63);
});

test('a branch file comes from that preview only, without cookies', async () => {
  let asked;
  const res = await get('/__b/claude-x/js/app.js?demo', async (u, init) => {
    asked = { u, cookie: init.headers.get('cookie') };
    return new Response('code', { headers: { 'content-type': 'text/javascript' } });
  }, { headers: { cookie: 'a=1' } });
  assert.equal(await res.text(), 'code');
  assert.deepEqual(asked, { u: 'https://claude-x-patra-bus-dev.patra-bus.workers.dev/js/app.js?demo', cookie: null });
});

test('nothing but a plain slug reaches the network', async () => {
  for (const p of ['/__b/evil.com%2F/', '/__b/a.b/', '/__b/-a/', '/__b/A/', '/x', '/__b/', '/__b/api/other']) {
    assert.equal((await get(p, never)).status, 404, p);
  }
  assert.equal((await get('/__b/claude-x/', never, { method: 'POST' })).status, 404);
  assert.equal((await get('/__b/claude-x?demo', never)).headers.get('location'), `${HOST}/__b/claude-x/?demo`);
});

test('a page gets the DEV button script; a missing preview gets a page with a way back', async () => {
  const html = async () => new Response('<body>app</body>', { headers: { 'content-type': 'text/html' } });
  assert.match(await (await get('/__b/claude-x/', html)).text(), /app<script type="module" src="\/js\/dev-switch.js"><\/script><\/body>/);
  for (const f of [async () => new Response('no', { status: 404 }), async () => { throw new Error('down'); }]) {
    const res = await get('/__b/claude-x/', f);
    assert.equal(res.status, 502);
    assert.match(await res.text(), /href="\/"/);
  }
});

test('the list: open PRs of this repo; when GitHub refuses, the last good one', async () => {
  const pr = (ref, repo = 'CostGal/patra-bus') => ({ number: 1, title: 'T', head: { ref, repo: { full_name: repo } }, base: { ref: 'dev' } });
  assert.equal((await get('/__b/api/list', async () => new Response('', { status: 403 }), {}, 0)).status, 502);
  const want = [{ slug: 'claude-a', pr: 1, title: 'T', base: 'dev' }];
  assert.deepEqual(await (await get('/__b/api/list', async () => Response.json([pr('claude/a'), pr('b', 'x/y')]), {}, 1)).json(), want);
  assert.deepEqual(await (await get('/__b/api/list', never, {}, 1000)).json(), want);
  assert.deepEqual(await (await get('/__b/api/list', async () => new Response('', { status: 403 }), {}, 1e6)).json(), want);
});

test('the panel: only on the dev site, keeps the screen', () => {
  assert.equal(isDevSite({ hostname: 'dev-patra-bus-dev.patra-bus.workers.dev' }), true);
  for (const hostname of ['costgal.github.io', 'localhost', 'patra-bus.patra-bus.workers.dev', 'patra-bus-dev.patra-bus.workers.dev.evil.com']) assert.equal(isDevSite({ hostname }), false);
  assert.equal(slugAt('/__b/claude-x/index.html'), 'claude-x');
  assert.equal(slugAt('/js/app.js'), '');
  assert.equal(branchUrl('claude-x', { search: '?demo', hash: '#/stop/1011' }), '/__b/claude-x/?demo#/stop/1011');
  assert.equal(branchUrl('', { search: '', hash: '' }), '/');
});

test('the panel asks again when GitHub refuses, and gives up in the end', async () => {
  let n = 0;
  const list = await loadList({ waitMs: 0, fetchFn: async () => (++n < 4 ? new Response('', { status: 502 }) : Response.json([{ pr: 1 }])) });
  assert.deepEqual([n, list], [4, [{ pr: 1 }]]);
  assert.equal(await loadList({ waitMs: 0, tries: 3, fetchFn: async () => { throw new Error('offline'); } }), null);
});

test('a PR title splits into the TEL number and the rest', () => {
  assert.deepEqual(splitTitle('TEL-66, TEL-185: arrival tiles fit'), { tel: 'TEL-66, TEL-185', title: 'arrival tiles fit' });
  assert.deepEqual(splitTitle('TEL-488 C: get-off alert: push'), { tel: 'TEL-488 C', title: 'get-off alert: push' });
  assert.deepEqual(splitTitle('Fix it: now'), { tel: '', title: 'Fix it: now' });
});
