// TEL-456: the local wrangler runtime only accepts functions and classes as named exports of the entry module
// (worker/src/index.js). These three are plain values, so they live here instead.
// TEL-399: every call to citybus.gr gives up after this long, so a hung upstream cannot hold a request open.
export const UPSTREAM_TIMEOUT_MS = 8000;
// TEL-399: after a failed live call, the same stop is not asked again for this long (same floor as a good answer).
export const FAIL_TTL_S = 15;
// The only metrics the app may report; every other metric is the worker's own (`feedback`, TEL-396 data quality).
export const APP_METRICS = ['open', 'install', 'new_device', 'active_week', 'active_month', 'returned_week'];
// TEL-488: the codes the push routes accept, as strings (leading zeros kept): stop as the live route (routes.js),
// route as the stats route (stats.js validCode).
export const STOP_RE = /^\d{1,6}$/;
export const ROUTE_RE = /^\d{1,8}$/;
