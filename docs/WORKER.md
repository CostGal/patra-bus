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
| `GET /health` | `{ok, tokenExp, cities: {id: {tokenExp}}, tokenTimer, reportClean, now}` | none | `tokenExp` is `null` when no token is stored. `tokenTimer: true` = this worker renews tokens on a timer (TEL-149). `reportClean` = the last run that deleted old reports (section 7), `null` before the first. |
| `POST /api/report` | `{ok: true}` | none | Problem report, section 7. |
| `POST /api/count` | `204`, no body | none | Anonymous counter, section 8. |
| `GET /stats` | Static HTML page, holds no data | none | Private stats page. |
| `GET /api/admin/counts` | Counter totals as JSON | none | Needs `Authorization: Bearer <STATS_TOKEN>`. |
| `GET /api/push/vapid` | `{publicKey}` | none | VAPID public key for the app, section 10. `503` without the secrets. |
| `POST /api/push/reminder` | `201 {id, expiresAt}` | none | Arrival reminder by Web Push, section 10. |
| `POST /api/push/getoff` | `201 {id, expiresAt}` | none | Get-off alert («κατέβα») by Web Push, section 10. `409 too_close` when the destination is the next stop. |
| `DELETE /api/push/{id}` | `204` | none | Cancel a reminder, section 10. Every other `/api/push/*` (the old push of TEL-256) is `404`. |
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
| `report-clean` | the last daily run that trashes old reports: `{day, ok, deleted, failed}` (section 7) | replaced once a day |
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
| `REMINDER` | `Reminder` | table `alerts`: push subscriptions with their reminder, at most 90 minutes each (section 10) | the city id (`patra`, `corfu`) |

Patras keeps the old name form because its history is older than multi-city.

Migrations in `worker/wrangler.toml`: `v1` adds `Reminder`, `v2` adds `Routine` and `Stats`, `v3` adds `Counters`, `v4` deletes `Reminder` and `Routine` with all their data (TEL-256), `v5` adds a new, empty `Reminder` (TEL-488). Old migrations are never edited or removed.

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

### Deleted after 12 months (TEL-504)

`cleanReports()` in `worker/src/report.js`, called by the cron trigger. The first run of each UTC day asks Notion for the pages of the database created more than 12 calendar months ago and moves them to Notion's trash, oldest first, at most 20 per day.

- A page is trashed only when its own `created_time` is past the 12 months and it has the `Category` and `Received` properties, so a wrong `NOTION_DB_ID` does not empty another database.
- The API cannot delete for good. Notion keeps a page 30 days in the trash and 30 more as «deleted», then it is gone. In the trash it can be restored by hand.
- The integration behind `NOTION_TOKEN` needs the capabilities «Read content» and «Update content», not only «Insert content». Without them every run fails.
- The last run is in KV (`report-clean`) and in `/health` as `reportClean: {day, ok, deleted, failed}`. `ok: false` = look at the worker's log (a status number, nothing of a report). Nothing alerts on it yet.
- Without the Notion secrets (staging) it does nothing. The Slack message of a report (Notion's automation) is not touched by this.

### Rate Limiting binding (TEL-402)

- `[[ratelimits]]` in `worker/wrangler.toml`: `REPORT_LIMIT` (3 / 60 s), `COUNT_LIMIT` (30 / 60 s) and `PUSH_LIMIT` (20 / 60 s, TEL-488, section 10). `namespace_id` production `4021`/`4022`/`4025`, staging `4023`/`4024`/`4026`, so the two never share counts. `period` can only be 10 or 60 s. Works on the Free plan (Kostas, 2026-11-30). A WAF rule would not apply to `workers.dev`.
- Key: `report:<IP>`, `count:<IP>` or `push:<IP>` (`CF-Connecting-IP`). Cloudflare keeps the count; we never store or log the IP (CLAUDE.md rule 4).
- The in-memory limiter (`recent` in `index.js`, also used by `/api/admin/counts`) drops, at every check, each IP with no request in the last 10 minutes. An IP stays only while it has one, until the next check after that, or until the isolate stops (CLAUDE.md rule 4).
- The count is approximate and separate per Cloudflare location, but shared by all isolates there. It adds to the in-memory limit and the daily cap, it does not replace them.
- No binding (unit tests, `node`) or an error from `limit()`: the request passes and the log says only `ratelimit failed`.
- The count limit allows CGNAT (many phones behind one mobile IP). Since TEL-397 a device's first open sends up to 5 calls (`new_device`, `open`, `active_week`, `active_month`, `install`). TEL-467 adds `returned_week`: still at most 5, `returned_week` never comes with `new_device` (a returning device sends `open`, `active_week`, `returned_week`, `active_month`, `install`). Well under 20 / 10 min and 30 / 60 s per IP, even for a few phones behind one CGNAT IP.

## 8. Anonymous counters

The rule is CLAUDE.md rule 4. This is the mechanics (`worker/src/counters.js`, `index.js` `countRoute` and `liveBody`, `admin.js`).

- Whitelist in code: `feedback`, `open`, `install`, `push`, `new_device`, `active_week`, `active_month`, `returned_week`, `upstream`, `upstream_fail`, `live_arr`, `sched_arr`. Cities come from the city table; `''` means no city.
- Recorded today: `feedback` by the worker after a report was forwarded, `push` by the `Reminder` object for each notification the push service accepted (TEL-488, section 10; only the city goes with it), and `open`, `install`, `new_device`, `active_week`, `active_month`, `returned_week` from `POST /api/count`. The /stats page shows it on «Usage» (TEL-488 PR C), `/stats#demo` from day 50 of its 60.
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

## 10. Web Push: the arrival reminder and the get-off alert (TEL-488)

The rules are CLAUDE.md rules 4 and 6 (Push), the decisions `docs/DECISIONS.md` (2026-12-14, TEL-449). Built from zero, not from the push removed in TEL-256. Code: `worker/src/webpush.js` (encryption, VAPID), `worker/src/reminder.js` (the Durable Object), `pushRoute()` in `index.js`. The app side is TEL-489/490.

Routes (every other `/api/push/*`, also the old paths `/api/push/key`, `/api/push/reminders`, `/api/push/reminders/{id}` and `/routines…`, stays `404` with CORS, which old installs read as done):

| Method and path | Body | Answer |
|---|---|---|
| `GET /api/push/vapid` | none | `200 {publicKey}`: the key the app subscribes with |
| `POST /api/push/reminder` | `{subscription: {endpoint, keys: {p256dh, auth}}, city, stop, route, minutes}` | `201 {id, expiresAt}` |
| `DELETE /api/push/{id}` | none | `204`, also when it was already sent, expired or never existed |

- Checks, cheapest first: path and method (`404`), origin (`403`), JSON content type (`415`) and `Content-Length` at most 2048 (`413`) for the POST, rate limit (`429`, below), VAPID secrets, `VAPID_SUBJECT` and the binding (`503 push_unavailable`), real body at most 2048 bytes (`413`), JSON (`400`), then `validReminder()` (`400` with the field). `DELETE` needs no secrets: cancelling always works.
- `subscription`: `https` only, no port or user, and only a known push service: `fcm.googleapis.com`, `updates.push.services.mozilla.com`, `web.push.apple.com` and hosts under `.push.apple.com`, `.notify.windows.com`, `.push.services.mozilla.com` (`PUSH_HOSTS` in `webpush.js`). So the worker never POSTs to an address someone chose. Only `endpoint` and the two keys are kept.
- `city` from the city table, `stop` 1-6 digits and `route` 1-8 digits as strings (leading zeros kept), `minutes` an integer 1-30.
- `id` = `{city}.{32 hex}`: the city, so `DELETE` finds the right object, and 128 random bits, so nobody can guess another's.
- Rate limit by IP (CLAUDE.md rule 4): 30 per 10 minutes in memory (`push:<IP>`, the same `recent` list as section 7), then 20 per 60 s through the binding `PUSH_LIMIT` (production `4025`, staging `4026`). Every `/api/push/*` route counts, the `404`s do not.

The Durable Object `Reminder` (binding `REMINDER`, migration `v5`): one object per city (name `patra`, `corfu`), table `alerts`.

- A row holds the subscription (endpoint and keys) and `{city, stop, route, minutes}` (a reminder) or `{city, stop, route, vehicleCode}` (a get-off alert, below), plus `created`, `next` (next check), `tries` (failed sends) and, for the get-off alert, `vehicle` (its `vehicleCode`), `sent` (how far it got) and `seen` (bit flags: seen close to N-2 / N-1, and live then). Nothing else: no IP, device id or location.
- Deleted when the (last) notification is sent, when the user cancels it, when the push service answers `404`/`410` (the subscription is gone), after 3 failed sends, or 90 minutes after it was made, whichever comes first. The alarm is set no later than that 90th minute, so the row never outlives it. Never written to logs, KV or Notion; logs carry only an error's name.
- At most 5 alerts per subscription (`429 too_many`) and 2000 per city (`503 push_full`).
- An alarm runs only while the city has alerts. Each run asks every stop it needs once, through `liveBody()` (the same 15 s cache key as the app), and runs are at least 15 s apart (`MIN_GAP_MS`), so this object never asks one stop more often than every 15 s. A failed alarm is never rethrown, because Cloudflare would retry it within seconds.
- Inside the object `liveBody` runs with `kv: false`: if the Cache API throws there, the answer is not cached at all instead of falling back to KV, whose 1,000 writes a day the token needs. Whether the Cache API inside a Durable Object shares the worker's cache is UNVERIFIED (checked on staging, section 3 and `docs/ARCHITECTURE.md`); if it does not, a stop that both the app and a reminder watch can be asked up to twice in 15 s.
- When: the bus is the first arrival of that route still to come (up to 15 s past, the age of a cached answer), live or scheduled. At `minutes` or less (the answer's `fetchedAt` taken into account) one notification is sent; otherwise the next check is half the time to that point, at least 20 s, at most 5 minutes, and 60 s when the route is not in the answer. A reminder set when the bus is already that close is sent on the first run.
- The message is data, not text: `{kind: 'reminder', id, city, stop, route, minutes, eta, live}` (`eta` in whole minutes). The app's service worker writes the Greek or English text (CLAUDE.md rule 3), so the worker holds no wording. `TTL` 60 s (a late «in 5 minutes» is wrong), `Urgency: high`.
- Counter: `push` +1 per notification the push service accepted, with only the city (section 8). A `404`/`410`, a failure or an expired alert counts nothing.

The get-off alert («κατέβα», TEL-488 PR C, `worker/src/getoff.js`):

| Method and path | Body | Answer |
|---|---|---|
| `POST /api/push/getoff` | `{subscription, city, stop, route, vehicleCode}`: `stop` = the destination | `201 {id, expiresAt}`, `409 {error: 'too_close'}` |

- Same checks and limits as the reminder. `vehicleCode` must be a string in one of the two forms of `docs/UPSTREAM-API.md` (trip form, or a number of 15-20 digits; 19 seen). The route must be in the city's `web/data/…/routes.json` and the destination on it, not its first stop and not twice (`400` with `route` or `stop`).
- The stops before the destination (N-2, N-1) come from that route's stop order, the same file the app reads, bundled into the worker. They are not stored: the row keeps `{city, stop, route, vehicleCode}` as rule 4 says, and N-2 / N-1 are worked out again on every run. If the route data changes under an alert, the alert is dropped. Known gap: a new `routes.json` reaches the worker only with its next deploy (the deploy workflow does not watch `web/data/`).
- **«Left a stop»** (Amarildo, 2026-12-16), only while the `vehicleCode` is no longer in that stop's own list, and only from successful answers:
  - it was in that stop's list **close to it** (≤ 3 minutes, `NEAR_S`) and is then missing from a **successful, non-empty** answer of the same stop. «Close» guards against a list that only shows the first few buses; or
  - it shows up **within a minute** (`AT_NEXT_S`) of the next stop: N-1 for leaving N-2, the destination for leaving N-1. This is for a bus alone on the line, whose stop's list is simply empty once it has passed.
  - A failed call, a timeout, an empty list and «no service» are never by themselves a sign that it left. From 4 minutes away (`WATCH_S`) the stop is checked every 20 s, so the close sighting is not missed. The destination is asked only when the bus may be past N-1 (`needsDestination()`: not in N-1's list, and past N-2 or seen close to N-1).
- Leaving N-2 sends `{kind: 'getoff', id, city, stop, route, left: 2, live}`, leaving N-1 sends `left: 1` and ends the alert. `live` is whether the bus was live at that sighting: a scheduled bus leaves the list at its timetable time, not when it really arrives, so the app can word it with care. If N-1 is left before «2 stops» went out, only `left: 1` is sent. A send is never retried (the bus has moved on); `404`/`410` ends the alert.
- **At registration** the object asks N-2, N-1 and, if the bus is in neither, the destination, to see where the bus already is (the user may get on at N-2 or N-1):
  - in N-2's list: both notifications to come;
  - not in N-2's non-empty list and close to N-1, or within a minute of N-1: past N-2, only `left: 1` to come;
  - not in N-1's non-empty list and close to the destination, or within a minute of it: `409 too_close`, nothing is kept (the next stop is the destination; the app says so in Greek and English, TEL-490);
  - anything unclear (empty, failed, not seen): both to come, and the «left» rule decides;
  - a destination that is the route's 2nd stop has no N-2: only `left: 1`.
- These registration calls go through the same 15 s memo per stop as the runs (`ask()` in `reminder.js`, which also remembers a failure), so the object never asks one stop twice in 15 s.
- Checked in `tests/getoff.test.mjs` with route 1014 (572 → 574 → 575 → 576).

Encryption (`webpush.js`, WebCrypto only, no library):

- The message: RFC 8291 (`aes128gcm`, RFC 8188), one record, a new key pair and salt for every message. The test is the RFC's own example, byte for byte (`tests/webpush.test.mjs`).
- VAPID (RFC 8292): an ES256 JWT with `aud` = the push service's origin, `exp` 1 hour (Apple refuses more), `sub` = `VAPID_SUBJECT`, the app's address (`https://costgal.github.io/patra-bus/`, a var in `wrangler.toml`), never an email.
- Keys: secret `VAPID_PUBLIC_KEY` (65 bytes, base64url) and secret `VAPID_PRIVATE_KEY` (32 bytes, base64url), the format `npx web-push generate-vapid-keys` prints. Staging and production each have their own pair. Without either, or with a malformed one, `/api/push/vapid` and `/api/push/reminder` answer `503`. A new pair makes every existing subscription useless: the app must subscribe again (TEL-489).

History: TEL-256 removed the first push (every `/api/push/*` answered `404`) and migration `v4` deleted the classes `Reminder` and `Routine` with all their data, for good. `v5` makes a new, empty `Reminder` under the same name; nothing of the old data exists.

## 11. Secrets and local run

Names only. Values never go in the repo (CLAUDE.md rule 7).

| Name | Used for | Lives in |
|---|---|---|
| `NOTION_TOKEN`, `NOTION_DB_ID` | problem reports | Cloudflare secret; `.dev.vars` locally (use a test database) |
| `STATS_TOKEN` | the `/stats` page | Cloudflare secret; `.dev.vars` locally |
| `SLACK_SIGNING_SECRET`, `ROUTINE_FIRE_URL`, `ROUTINE_FIRE_TOKEN` | waking the Slack check (section 13) | Cloudflare secret, production only |
| `ROUTINE_FIRE_URL_AMARILDO`, `ROUTINE_FIRE_TOKEN_AMARILDO` | waking Amarildo's Slack check (section 13, TEL-484); without them only he is not woken | Cloudflare secret, production only |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` | Web Push (section 10); without them push answers `503` | Cloudflare secret, a different pair for staging and production; `.dev.vars` locally (your own pair) |

- A production secret is set by Kostas with `npx wrangler secret put <NAME> --config worker/wrangler.toml` (staging: add `--env staging`). This changes a secret only; it deploys nothing.
- VAPID (TEL-488): `npx web-push generate-vapid-keys` prints a public and a private key; each goes into its own `wrangler secret put` prompt, never into a file, chat or commit. One pair for staging, another for production. The public key is not secret (the app gets it from `/api/push/vapid`), but it is kept as a secret beside its pair so the two always change together.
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
