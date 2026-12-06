// TEL-455: when the dev badge shows, and the URL each test state reloads with.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isDevPage, searchFor, DEV_HOST } from '../web/js/dev-tools.js';

test('dev page: the dev host or ?dev, nothing else', () => {
  assert.equal(isDevPage({ hostname: DEV_HOST, search: '' }), true);
  assert.equal(isDevPage({ hostname: 'localhost', search: '?dev' }), true);
  assert.equal(isDevPage({ hostname: 'localhost', search: '?demo&dev' }), true);
  assert.equal(isDevPage({ hostname: 'costgal.github.io', search: '' }), false);
  assert.equal(isDevPage({ hostname: 'abcd1234-patra-bus-dev.patra-bus.workers.dev', search: '?demo' }), false);
  assert.equal(isDevPage({ hostname: 'x', search: '?device=1' }), false);
});

test('state buttons keep ?dev and pick the demo mode', () => {
  assert.equal(searchFor(''), '?dev');
  assert.equal(searchFor('demo'), '?demo&dev');
  assert.equal(searchFor('error'), '?demo=error&dev');
  assert.equal(searchFor('stale'), '?demo=stale&dev');
});
