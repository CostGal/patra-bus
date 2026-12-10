// TEL-456: the local wrangler runtime only accepts functions/classes as named exports of the entry module. Catches
// a future plain-value export (like UPSTREAM_TIMEOUT_MS, FAIL_TTL_S or APP_METRICS used to be) before it breaks dev:worker.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as index from '../worker/src/index.js';

test('every named export of worker/src/index.js is a function or class', () => {
  for (const [name, value] of Object.entries(index)) {
    if (name === 'default') continue;
    assert.equal(typeof value, 'function', `${name} should be a function or class`);
  }
});
