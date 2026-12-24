import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldAsk } from '../web/js/stats-ask.js';

test('shouldAsk: once, not in the first session, not with Global Privacy Control (TEL-501)', () => {
  assert.equal(shouldAsk({ answered: false, first: false }), true);
  assert.equal(shouldAsk({ answered: true, first: false }), false);
  assert.equal(shouldAsk({ answered: false, first: true }), false);
  assert.equal(shouldAsk({ answered: false, first: false, gpc: true }), false);
  assert.equal(shouldAsk({ answered: true, first: true, gpc: true, preview: true }), true, '?stats-ask always shows it');
});
