# API worker

This doc covers the Cloudflare Worker `patra-bus` in `worker/`: a proxy and cache in front of citybus.gr, so the citybus token never reaches the browser. It is Amarildo's area.

## 1. What it does

- The app asks the worker for live arrivals, stops and lines. The worker asks citybus.gr (with its own token), cleans the answer and caches it.
- It also takes problem reports (to Notion), anonymous daily counters, and keeps delay statistics.
- It imports three files from `web/js/`, so app and worker use the same logic: `arrivals.js` (live vs scheduled), `cities.js` (city table), `report.js` (report validation).
- A change to those files also redeploys the worker. The list of watched paths is in `.github/workflows/worker-deploy.yml` (see `docs/CI-AND-DEPLOY.md`).

### Addresses (TEL-435)

| Worker | Custom domain | workers.dev (kept) |
|---|---|---|
| production `patra-bus` | `https://api.projectcodehq.com` | `https://patra-bus.patra-bus.workers.dev` |
| staging `patra-bus-staging` | `https://staging-api.projectcodehq.com` | `https://patra-bus-staging.patra-bus.workers.dev` |

- Why a custom domain: the Cache API (`caches.default`, section 3) does nothing on `*.workers.dev`, so every request there is a `MISS` and goes to citybus.gr. On a custom domain it works. The domain `projectcodehq.com` is in the same Cloudflare account as the worker (Kostas, 2026-12-05).
- Set in `worker/wrangler.toml` as `routes = [{ pattern = "…", custom_domain = true }]`, at the top level and again in `[env.staging]`. Cloudflare makes the DNS record and the certificate on deploy. Wrangler (4.149, `wrangler-dist/cli.js`): when `routes` exist, `workers_dev` defaults to off, so `workers_dev = true` is written out in both; and an environment without its own `routes` inherits the top-level ones, which would move the production domain to staging.
- `workers.dev` stays on for app versions that still call it. Since v0.9.5 the app calls the custom domain (`API_BASE` in `web/js/api.js`); older installed versions keep calling `workers.dev` until they update.
- Production has had its domain since v0.9.4 (2026-12-06). The deploy token needs rights on the zone `projectcodehq.com`.
- `ALLOWED_ORIGIN` (section 6) does not change: it lists the app's addresses, not the worker's.

## 2. Routes

The router is `fetch()` in `worker/src/index.js` (lines 332-393). Path parsing for the read-only routes is `worker/src/routes.js`. `{city}` is `patra` or `corfu`. Without a city prefix the path means Patras, and these aliases are kept on purpose.

| Method and path | Returns | Cache | Notes |
|---|---|---|---|
| `GET /api/{city}/live/:code` | Normalized live arrivals for a stop | 15 s | `:code` is 1-6 digits. Header `X-Cache`. |
| `GET /api/{city}/stops` | All stops of the city | 24 h | Passed through from citybus.gr. |
| `GET /api/{city}/lines` | All lines of the city | 24 h | Same. |
| `GET /api/{city}/stats/:route/:stop` | Delay summary, see section 9 | 10 min | Codes must be 1-8 digits, else 400. |
| `GET /api/live/:code`, `/api/stops`, `/api/lines`, `/api/stats/:route/:stop` | Same as above, for Patras | same | Aliases. |
| `GET /version` | `{api, minApp, app, build}` | none | Oldest app version this worker serves, and the release and commit it runs (section 12). |
| `GET /health` | `{ok, tokenExp, cities: {id: {tokenExp}}, tokenTimer, now}` | none | `tokenExp` is `null` when no token is stored. `tokenTimer: true` = this worker renews tokens on a timer (TEL-149). |
| `POST /api/report` | `{ok: true}` | none | Problem report, section 7. |
| `POST /api/count` | `204`, no body | none | Anonymous counter, section 8. |
| `GET /stats` | Static HTML page, holds no data | none | Private stats page. |
| `GET /api/admin/counts` | Counter totals as JSON | none | Needs `Authorization: Bearer <STATS_TOKEN>`. |
| `/api/push/*` (any method) | `404` | none | Push was removed (TEL-256), section 10. |
| `POST /api/slack/events` | `204` (or Slack's challenge) | none | From Slack only: wakes Kostas's and Amarildo's Slack checks, section 13. |

Other behaviour:

- `OPTIONS` answers `204` with the CORS headers (`GET, POST, DELETE, OPTIONS`, preflight cached 24 h).
- Any other method on a read route, and any unknown path, gives `404 {error: 'not_found'}`.
- An unknown city gives `404`. A failed upstream call gives `{error: 'upstream', status}` with the upstream status or `502`. A failed stats Durable Object gives `503 {error: 'stats_unavailable'}` and is not cached. Any other error is our own bug: `500 {error: 'internal'}` (TEL-404). All of them carry `Cache-Control: no-store`.
- `/stats` and `/api/admin/counts` send no CORS header on purpose, so no other site can read them.

## 3. Caching

- The helper is `cachedBody()` in `index.js` (line 156). It uses the Cloudflare Cache API (`caches.default`) with a key that always contains the city: `live/{city}/{code}`, `stats/{city}/{route}/{stop}`, `{city}/stops`, `{city}/lines`. Stop codes repeat between cities, so the city must be in the key.
- The Cache API works only on the custom domain, not on `workers.dev` (section 1, Addresses).
- Namespace (TEL-435): every key goes through `cacheKey(env, key)` and becomes `https://patra-bus.cache/{CACHE_NS}/{key}`. `CACHE_NS` is a var in `worker/wrangler.toml`: `prod` at the top level, `staging` in `[env.staging]`; missing means `prod`. Both workers are on the same zone and share `caches.default`, so without it a staging build with a different answer shape would fill the cache that real users read.
- Fallback: if the Cache API throws (a risk inside Durable Objects), a copy goes to KV as `memo/{key}` for 60 s. This path is not proven in production.
- The browser always gets `Cache-Control: no-store`, except stats, which sends `public, max-age=600`.
- Header `X-Cache: HIT|MISS` is on live, stats, stops and lines. On a HIT, `fetchedAt` in the body is the time of the original upstream fetch, not of this request. The app uses it to age the countdowns.
- Upstream 404 for live means "no departures now". The worker answers `200 {vehicles: [], noService: true}` and caches it like any other answer.
- An empty or invalid upstream body counts as an error and is not cached.
- Negative cache (TEL-399): when a live call fails (5xx, empty or invalid body, timeout, no token), a marker `fail/live/{city}/{code}` is kept for 15 s (Cache API, or KV `memo/…` as fallback). Meanwhile that stop answers `502 {error: 'upstream'}` without calling citybus.gr. A broken upstream gets fewer calls, not more.
- Every call to citybus.gr (city page and API) gives up after 8 s (`UPSTREAM_TIMEOUT_MS`).

## 4. Token handling

- The token is inside the HTML of the city page (`https://{city}.citybus.gr/el/stops`) as `const token = '…'`. The page URL comes from `web/js/cities.js`.
- It is stored in KV as `token/{city}` with the expiry date (`exp`) read from the JWT. The KV entry expires with the token.
- A request fetches it when needed: no token stored, or fewer than 5 minutes left.
- A timer (cron trigger, every 10 min, TEL-149) renews each city's token when it has under 6 hours left (`renewTokens()`), so normally no user waits for a scrape and `/health` shows a real expiry for both cities. Most runs only read KV; the city page is fetched about once per 48 hours per city. Staging runs the same timer.
- A scraped token never replaces a stored one that expires later (TEL-148); each scrape logs both expiry dates (never the token).
- On upstream `401` or `403`, the worker scrapes a fresh token and retries once, now with a `Referer` header.
- One scrape at a time per city (per isolate): requests that arrive meanwhile wait for the same scrape (TEL-399).
- A scraped token that has already expired is not stored or used; the request fails with `502`.
- If storing the token in KV fails, the request still uses it; the next request scrapes again.
- Upstream facts (endpoints, token format, `0/0` coordinates) are in `docs/UPSTREAM-API.md`. They are not repeated here.

## 5. Storage

KV namespace `patra-bus-token`, binding `KV`:

| Key | Holds | Lifetime |
|---|---|---|
| `token/{city}` | `{token, exp}` | until the token expires |
| `report-day/{YYYY-MM-DD}` | number of reports forwarded that UTC day | 2 days |
| `memo/{cache key}` | fallback copy of a cached answer | 60 s |
| `slack/thread/{channel}/{ts}` | `1`: a Slack thread where Kostas was tagged (section 13) | 7 days |
| `slack/fire-cooldown` | `1`: the Slack check was woken in the last minute | 60 s |
| `slack/amarildo/thread/{channel}/{ts}` | `1`: a Slack thread where Amarildo was tagged or wrote (section 13, TEL-484) | 7 days |
| `slack/amarildo/fire-cooldown` | `1`: Amarildo's Slack check was woken in the last minute | 60 s |

Durable Objects (all SQLite-backed, class names in `worker/src/index.js`):

| Binding | Class | Holds | Object name |
|---|---|---|---|
| `STATS` | `Stats` | last 200 delay samples and pending sightings | Patras `{route}/{stop}`; other cities `{city}/{route}/{stop}` |
| `COUNTERS` | `Counters` | table `counts(day, metric, city, n)` | `global` (one object) |

Patras keeps the old name form because its history is older than multi-city.

Migrations in `worker/wrangler.toml`: `v1` adds `Reminder`, `v2` adds `Routine` and `Stats`, `v3` adds `Counters`, `v4` deletes `Reminder` and `Routine` with all their data (TEL-256). Old migrations are never edited or removed.

## 6. CORS

- `ALLOWED_ORIGIN` in `worker/wrangler.toml` is a comma-separated list. Production: `https://costgal.github.io`, `http://localhost:8080`, `https://patra-bus-dev.patra-bus.workers.dev`, `https://*-patra-bus-dev.patra-bus.workers.dev`. Staging has the same list without the first entry.
- An entry is an exact origin, or one with a single `*` inside the first host label. `*` stands for one or more of `a-z`, `0-9`, `-`. That matches preview URLs of one project and nothing else. Any other use of `*` matches nothing. If the variable is missing or empty, no origin is allowed (TEL-404; it used to mean `*`); `*` must be written out. Code: `worker/src/origin.js`.
- An allowed origin is echoed back in `Access-Control-Allow-Origin`. An unknown origin, a missing one and `Origin: null` get no `Access-Control-Allow-Origin` at all, also on `OPTIONS`, so the browser blocks the answer (TEL-404). The worker never sends the word `null`: it would match `Origin: null` (sandboxed iframes, `file://`, `data:`).
- This only stops browsers running other sites. A script or `curl` can still call GET routes. `POST /api/report` and `POST /api/count` also refuse a request whose `Origin` is not allowed (`403`). A request with no `Origin` passes.

## 7. Problem reports (`POST /api/report`)

Code: `reportRoute()` in `index.js` (line 268), `worker/src/report.js`. Checks run in this order, cheapest first:

1. Method is `POST`, else `404`.
2. Origin allowed, else `403`.
3. `Content-Type: application/json`, else `415`.
4. `NOTION_TOKEN` and `NOTION_DB_ID` exist, else `503`.
5. `Content-Length` and the real body size at most 8192 bytes, else `413`. The body is read with `readBodyCapped`, which stops at the limit, so a chunked body with no `Content-Length` is never read in full (TEL-415).
6. At most 3 reports per IP per 10 minutes, else `429`. The count lives in memory of one isolate (a running copy of the worker), so it is not global. Then at most 3 per IP per 60 s through the Rate Limiting binding `REPORT_LIMIT`, else `429` with `Retry-After: 60` (TEL-402, see below).
7. Body is valid JSON, else `400`.
8. Honeypot field `hp` non-empty: answers `200 {ok: true}` and sends nothing.
9. `validateReport()` from `web/js/report.js` (category, message 10-2000 characters, optional email, whitelisted diagnostics), else `400` with the field name.
10. Daily cap of 100 reports for all clients, key `report-day/{date}` in KV. The date is the UTC day. Over the cap gives `429`. If KV fails, the cap is skipped.
11. One page is created in the Notion database (8 s timeout). A failure gives `502 forward_failed`, and the log has the status only.

The page has the title `{Category}: {first line}`, with `[preview] ` in front when the origin matched the `*` pattern. It also has Category, Status `New`, Received, City and Email, the message text, and the diagnostics as a JSON block: the app's version (`v`) and commit (`build`), and under `worker` the release and commit of the worker that took the report (from its own `APP_RELEASE`/`APP_BUILD`, `null` when the deploy did not set them; TEL-214). The worker stores nothing itself, and the IP is never forwarded. Without the Notion secrets the endpoint answers `503` and the app says the form is unavailable.

### Rate Limiting binding (TEL-402)

- `[[ratelimits]]` in `worker/wrangler.toml`: `REPORT_LIMIT` (3 / 60 s) and `COUNT_LIMIT` (30 / 60 s). `namespace_id` production `4021`/`4022`, staging `4023`/`4024`, so the two never share counts. `period` can only be 10 or 60 s. Works on the Free plan (Kostas, 2026-11-30). A WAF rule would not apply to `workers.dev`.
- Key: `report:<IP>` or `count:<IP>` (`CF-Connecting-IP`). Cloudflare keeps the count; we never store or log the IP (CLAUDE.md rule 4).
- The in-memory limiter (`recent` in `index.js`, also used by `/api/admin/counts`) drops, at every check, each IP with no request in the last 10 minutes. An IP stays only while it has one, until the next check after that, or until the isolate stops (CLAUDE.md rule 4).
- The count is approximate and separate per Cloudflare location, but shared by all isolates there. It adds to the in-memory limit and the daily cap, it does not replace them.
- No binding (unit tests, `node`) or an error from `limit()`: the request passes and the log says only `ratelimit failed`.
- The count limit allows CGNAT (many phones behind one mobile IP). Since TEL-397 a device's first open sends up to 5 calls (`new_device`, `open`, `active_week`, `active_month`, `install`). TEL-467 adds `returned_week`: still at most 5, `returned_week` never comes with `new_device` (a returning device sends `open`, `active_week`, `returned_week`, `active_month`, `install`). Well under 20 / 10 min and 30 / 60 s per IP, even for a few phones behind one CGNAT IP.

## 8. Anonymous counters

The rule is CLAUDE.md rule 4. This is the mechanics (`worker/src/counters.js`, `index.js` `countRoute` and `liveBody`, `admin.js`).

- Whitelist in code: `feedback`, `open`, `install`, `push`, `new_device`, `active_week`, `active_month`, `returned_week`, `upstream`, `upstream_fail`, `live_arr`, `sched_arr`. Cities come from the city table; `''` means no city.
- Recorded today: `feedback` by the worker after a report was forwarded, and `open`, `install`, `new_device`, `active_week`, `active_month`, `returned_week` from `POST /api/count`. `push` is on the whitelist but no code records it.
- Data quality (TEL-396), counted by the worker itself, only on the live route and only when it really calls citybus.gr (cache MISS in `liveBody`). The app can never send them (`APP_METRICS` in `constants.js` holds only the app's metrics: `open`, `install`, `new_device`, `active_week`, `active_month`, `returned_week`). Per Athens day × city, nothing else:
  - `upstream` +1 per live call. A `401`/`403` with its one retry is one call. The token scrape is not counted on its own. A `404` (no service) is a normal call.
  - `upstream_fail` +1 when that call ends in an error: an error status (not `404`), an empty, unreadable or invalid body, a timeout or network error, or no usable token. A retry that fails again is still one failure, so `upstream_fail` ≤ `upstream`.
  - `live_arr` / `sched_arr` + the number of live / scheduled arrivals in the answer, after duplicates are dropped (what the app shows). The same bus counts again on every fresh answer: it is arrivals sent, not buses.
  - Nothing on a cache HIT, a KV memo or behind the failure marker (no call was made). `/stops` and `/lines` are not counted.
  - One Durable Object request per MISS: `recordCounts(env, city, {upstream: 1, live_arr, sched_arr})`, or `{upstream: 1, upstream_fail: 1}`, always through `ctx.waitUntil`, never on the response path. Zero amounts are left out. The object adds every amount in one transaction; an amount must be an integer 0…1000 (`MAX_ADD`), else the whole request is refused with `400`.
  - Cost on the free plan (limits shared by staging and production, reset 00:00 UTC; over a limit, further operations of that type fail): Durable Objects 100,000 requests/day, SQLite 100,000 rows written/day (Cloudflare docs source, `cloudflare/cloudflare-docs`, branch `production`, `src/content/partials/durable-objects/durable-objects-pricing.mdx`, read 2026-11-30). These counters add 1 request and 1–3 upserts per MISS (a new row of the day may also write its primary-key index; D1's pricing FAQ says writing an indexed column adds at least one row written). `upstream` itself is the number of MISSes, so the page shows what the counters cost. The delay stats (`recordStats`) already add 1 request per tracked route per MISS.
- The app sends only `{metric, city}`. `open` goes at most once per device per Athens day, `install` once, on the first launch as an installed app. TEL-397: `new_device` once, on the first open ever (a device that had already sent `open` or `install` before is only marked, not counted); `active_week` on the first open of each Athens week (Monday to Sunday) and `active_month` on the first open of each calendar month, so the days of one week (month) add up to that week's (month's) active devices. TEL-467: `returned_week` goes with this week's `active_week`, only when the device's `usageWeek` (read before it is replaced) is the Monday of the week before, i.e. it was counted in `active_week` last week, and never in the same open as `new_device`. `returned_week / active_week` of the same week is the share of devices that came back. Known limit: a `returned_week` that fails after `active_week` succeeded is lost, not retried (next time `usageWeek` is already this week and the device keeps no other marker), so the number can be a little low, never double. On «Usage» the 7 / 30-day cards are rolling windows, so they are close to, not exactly, a calendar week or month. The device keeps only the week's Monday, the month and a flag (`usageWeek`, `usageMonth`, `usageNew` in `store.js`). Nothing is sent with the Settings switch off, with Global Privacy Control, in `?demo`, or from any site other than `https://costgal.github.io`. Client code: `web/js/usage.js`.
- `POST /api/count` checks: origin (`403`), JSON content type (`415`), `Content-Length` at most 200 bytes (`413`, before the body is read), 20 per IP per 10 minutes in memory and 30 per IP per 60 s through `COUNT_LIMIT` (`429`), real body at most 200 bytes (`413`, read only up to the limit, TEL-415), valid metric and city (`400`). It answers `204`.
- Requests from `*`-pattern preview origins and from `localhost` or `127.0.0.1` get the same `204` but are not counted. A request with no `Origin` header is counted.
- A row is one number per (Athens day, metric, city), kept in the `Counters` object. An increment (1 from the app, an amount from the worker) is added inside the object, so it is safe against two requests at once. A counting error is logged and never breaks the request.
- Reading: `GET /stats` serves a page with a password field. The page calls `GET /api/admin/counts` with the token in a header, never in a URL. The answer has today's date, totals for today, 7 days, 30 days and all time, and the last 30 days per day. For the page it also has, worked out from the same rows (nothing new is counted): `days60` (the last 60 days, oldest first) and per metric and city `prev7` and `prev30` (the 7 / 30 days before the last 7 / 30) and `series` (one number per day of `days60`, 0 for a missing day). The page is `worker/src/stats-page.js` (TEL-392): on the tab «Usage», a card per metric with the period's total against the period before, coloured by what a rise means (`LABELS.up`: opens and installs up = green, feedback up = orange), then a bar chart per day of the chosen metric (stacked by city), the details of a picked day, and the raw tables closed at the bottom; a period switch (7 / 30 days) and a city switch (All / Patras / Corfu); `push` is hidden. TEL-467: after «Active this week» a share card «Came back» = `returned_week / active_week` of the same period and city, in % (`LABELS.ratio.came_back`, same drawing as Live share: chip in points, % chart on a 0–100% axis, a row in the day details, `—` for 0 / 0); `returned_week` itself has no card (`LABELS.cardless`) and stays in the day details and the raw tables. Its `since: 'returned_week'` makes the days before the first day with any `returned_week` (all cities) no data, so the weeks before it existed show `—`, never 0% or a fall, and a period that starts before that day is counted only from it. The first 1–2 weeks after the Release, «Came back» comes out a little low: some devices still run the old version, and if the Release is out mid-week, devices that already sent `active_week` that week send no `returned_week` until the Monday. It is not a fall. A second tab «Data quality» (TEL-396) shows the worker's own counters `upstream`, `upstream_fail`, `live_arr`, `sched_arr` (counted by TEL-396 PR A) with the same controls: cards Live share (`live_arr / (live_arr + sched_arr)`, worked out in the page, chip in percentage points, `—` for 0 / 0), Citybus calls (grey chip, `up: 'neutral'`), Failed calls with the failure rate next to it, Live arrivals, Scheduled arrivals; Live share and Failed calls chart a % per day for the chosen city or all together; the day details add a Live share row; «Lowest live share» / «Highest failure rate» leave out today, which is not over. Each tab shows only its own metrics (`LABELS.groups`): these four never show on «Usage», where an unknown metric still shows in grey. Without them in the answer the tab says there are no numbers yet. A new tab is one entry in `TABS`. `/stats#demo` shows made-up numbers made in the page (`makeDemo`), with a DEMO badge and banner; it never calls `/api/admin/counts`, the token form is gone, and leaving the demo empties the page, so fake and real numbers never mix. Only the `/stats` page has `img-src data:` in its CSP, for its favicon (Kostas, 2026-11-30); `/api/admin/counts` and every other route keep their headers. A wrong token gives `401`; no `STATS_TOKEN` gives `503`. The page turns each failed answer into a plain message (`loginError`, TEL-430): it reads the answer's `error` first, then the status. `stats_unavailable` says stats are not set up on this server and that the token was not checked; `401` a wrong token; `429` wait 10 minutes; another `5xx` a server problem, try again (with the status); no answer at all, check the connection; anything else an unexpected answer (with the status). The token is never in a message, a log or the URL. Rate limit (TEL-403): before the token is compared, the worker checks, recording nothing, whether this IP had 3 wrong tokens in the last 10 minutes (`rateBlocked`); if so it answers `429` (`Retry-After: 600`) without comparing, even for the right token. Only a wrong token is recorded (`rateLimited`), so the right token can load the page any number of times, and a `429` does not restart the 10 minutes. Everyone behind the same IP (e.g. CGNAT) shares the block.
- The /stats page is English only (Kostas, 2026-11-27); CLAUDE.md rule 3 is for the app, not this private page.

## 9. Delay statistics (`Stats`)

- Fed only by live answers the worker fetched anyway (cache MISS, upstream answered). It never makes extra upstream calls.
- A vehicle seen as scheduled at a stop, with scheduled time T, is remembered. When the same vehicle shows as live at that stop with an ETA of 5 minutes or less, delay = live arrival minus T is saved once. Delays beyond 45 minutes are ignored (a different lap).
- Each object keeps the last 200 samples. Pending sightings expire after 3 hours.
- `GET .../stats/:route/:stop` returns `{samples, medianDelaySec, p80DelaySec, updatedAt}`. With no samples the two delays are `null`.

## 10. Push and routines (removed)

Push reminders and weekly routines were removed (plan TEL-298, work TEL-256):

- Every `/api/push/*` answers `404 {error: 'not_found'}` with CORS headers. Old installs read anything under 500 as done and stop retrying. `OPTIONS` still allows `DELETE` for their preflight; it can go later on its own card.
- Migration `v4` deleted the `Reminder` and `Routine` classes and all their stored data. This cannot be undone, and reverting the code does not bring it back. Bringing the feature back means building it again with a new migration (`v5`, new classes).
- The VAPID secrets in Cloudflare are deleted by Kostas once the production deploy with `v4` is checked.

## 11. Secrets and local run

Names only. Values never go in the repo (CLAUDE.md rule 7).

| Name | Used for | Lives in |
|---|---|---|
| `NOTION_TOKEN`, `NOTION_DB_ID` | problem reports | Cloudflare secret; `.dev.vars` locally (use a test database) |
| `STATS_TOKEN` | the `/stats` page | Cloudflare secret; `.dev.vars` locally |
| `SLACK_SIGNING_SECRET`, `ROUTINE_FIRE_URL`, `ROUTINE_FIRE_TOKEN` | waking the Slack check (section 13) | Cloudflare secret, production only |
| `ROUTINE_FIRE_URL_AMARILDO`, `ROUTINE_FIRE_TOKEN_AMARILDO` | waking Amarildo's Slack check (section 13, TEL-484); without them only he is not woken | Cloudflare secret, production only |

- A production secret is set by Kostas with `npx wrangler secret put <NAME> --config worker/wrangler.toml` (staging: add `--env staging`). This changes a secret only; it deploys nothing.
- Copy `worker/.dev.vars.example` to `worker/.dev.vars` (ignored by git). Every line is optional; without it only that feature answers `503`.
- Run locally with `npm run dev:worker` (port 8787, local KV and Durable Objects, nothing reaches Cloudflare). On `localhost` the app calls `http://localhost:8787` (`API_BASE` in `web/js/api.js`).
- Setup steps are in `CONTRIBUTING.md`. Deploys are in `docs/CI-AND-DEPLOY.md`.

## 12. Compatibility (`/version`)

Installed apps update late (the service worker swaps files on the next visit), so for a while old apps call the new worker. These rules keep them working.

- `GET /version` answers `{api, minApp, app, build}` from `worker/src/version.js`. `app` and `build` (TEL-406) are the release this worker runs (production: the tag without `v`; staging: `staging-<branch>`) and the first 8 characters of its commit. The «Worker deploy» Action passes them as vars (`APP_RELEASE`, `APP_BUILD`); they are `null` when missing (local runs). The app shows them at the bottom of Settings, next to its own version. `minApp` is the oldest app version (`APP_VERSION` in `web/js/i18n.js`) this worker still serves. `api` is the contract version, `1` today.
- **Only add fields.** A field the app reads is never renamed, removed or given another type in the same release. To change one: add the new field next to the old one, ship the app that reads the new one, and remove the old one in a later release.
- **The worker goes up first.** A release that needs a new worker field deploys the worker (staging, then production) before the web files that read it.
- **`minApp` goes up only when an older app really breaks**, never just because a new version exists. A test fails if `minApp` is newer than the app in `web/`.
- **`api` goes up only for a change old apps cannot read**, which the rules above should make rare.
- The contract test `tests/worker-contract.test.mjs` (part of `npm test`) lists every field the app reads from `/version`, `/health`, live (with and without service), stats and errors. A new field passes; a removed, renamed or retyped one fails. A new field the app starts reading goes into the test's `CONTRACT` in the same PR.
- The app reads `/version` once after boot (`web/js/app-update.js`, TEL-286) and shows «update the app» when it is older than `minApp`.

## 13. Slack check wake-up (`POST /api/slack/events`, TEL-480, TEL-484)

Kostas's Slack check is a Claude Code routine (scheduled task) that reads Slack messages for him and answers or
brings them to him (TEL-479). Amarildo has his own (TEL-484). This route starts them as soon as a message arrives,
instead of waiting for the clock. Each person is one entry of `PEOPLE` in the code: Slack id, two secrets, KV keys,
the text of the wake call.

- Slack («Telematica Bot», Event Subscriptions, bot events `message.channels` and `message.groups`) POSTs every
  message of the channels the bot is in. The route checks Slack's signature (`SLACK_SIGNING_SECRET`, 5-minute window),
  answers the one-time `url_verification`, and ignores Slack's retries (`X-Slack-Retry-Num`).
- It keeps only human messages not sent by Kostas (`U0AE6A2EWN8`; Claude posts as him, so its own posts never wake
  it) that tag him, or that reply in a thread where he was tagged (KV `slack/thread/…`, 7 days).
- Then it calls the routine's API (`ROUTINE_FIRE_URL`, `Bearer ROUTINE_FIRE_TOKEN`) at most once a minute. The call
  carries no Slack text: the routine reads Slack itself. The worker stores no message text, user or IP.
- Amarildo (`U0ADZ9QM7PF`, TEL-484): the same, for messages not sent by him (Claude posts as him), with his own KV
  keys (`slack/amarildo/thread/…`, `slack/amarildo/fire-cooldown`), his own 60 s cooldown and his own secrets
  (`ROUTINE_FIRE_URL_AMARILDO`, `ROUTINE_FIRE_TOKEN_AMARILDO`). One difference: his own message marks its thread
  (7 days) and wakes nothing, so later replies there by others wake him. Messages by Kostas (and Kostas's Claude) wake
  Amarildo like anyone else's; the sender is skipped only for that same person. One message that tags both wakes both.
- Without `SLACK_SIGNING_SECRET` or Kostas's two secrets it answers `503` and does nothing. Without Amarildo's two
  secrets Amarildo is simply not woken and Kostas works as before. Code: `worker/src/slack-events.js`.
