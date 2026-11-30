// GET /version: which app versions this worker still serves, and which release it runs. Rules: docs/WORKER.md section 12.
// API_VERSION goes up only for a change that old apps cannot read (the contract test in
// tests/worker-contract.test.mjs fails first). MIN_APP_VERSION goes up only when an older app really breaks.
export const API_VERSION = 1;
export const MIN_APP_VERSION = '0.9.0-beta.1';

// TEL-406: app / build = which release and commit this worker runs. The «Worker deploy» Action passes them as vars
// (APP_RELEASE from the release tag, APP_BUILD = first 8 characters of the commit); null when they are missing.
export const versionBody = (env = {}) => ({
  api: API_VERSION, minApp: MIN_APP_VERSION, app: env.APP_RELEASE || null, build: env.APP_BUILD || null,
});
