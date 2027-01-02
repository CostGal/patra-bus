# Telematica architecture

*A plain-language overview. Details for people who code are in the docs listed under "More detail" at the end.*
*Words in **bold** with a ⓖ are explained in [GLOSSARY.md](GLOSSARY.md).*

## The big picture
Telematica is a web app that works like a phone app (a **PWA** ⓖ). Its files sit on **GitHub Pages** ⓖ and run entirely on your phone.
The phone never talks to the bus company directly. It asks our own small program, the **Cloudflare Worker** ⓖ, which holds the secret
**API token** ⓖ for citybus.gr, asks citybus.gr "which buses are coming to stop 1011?", tidies the answer and remembers it for 15 seconds
so many phones asking the same question cost only one call. The tidy-up step marks each bus as **live** (it has GPS coordinates) or
**scheduled** (coordinates are `0/0`, so it is only the timetable). The phone repeats the question every 20 seconds while the app is visible.
The list of stops, lines and routes is not fetched live: it is saved as files in the repo (`web/data/`). The Worker also keeps a few things
(the token, delay statistics, anonymous daily counts, arrival reminders) in **Durable Objects** ⓖ and **KV** ⓖ. For an arrival reminder the Worker keeps the
phone's **push subscription** ⓖ for at most 90 minutes, watches that stop on its own and sends one **Web Push** ⓖ notification (TEL-488, see [WORKER.md](WORKER.md) section 10).
The app side comes in TEL-489/490; routines stay removed (TEL-256).

## Data flow
```
 citybus.gr (upstream)  <--token, bus questions--  Cloudflare Worker "patra-bus"  <--/api/{city}/live/1011--  Phone (PWA)
   (patra / corfu)                                  - token kept in KV                 ^  asks every 20 s,        - favourites, settings,
                                                    - 15 s cache per stop              |  only while visible        saved places
                                                    - live vs scheduled                |                           - your location (never sent to us)
                                                    - Durable Objects: delay stats,    |  files from GitHub Pages
                                                      anonymous daily counts,          +-- (web/ folder, offline copy via service worker)
                                                      arrival reminders (≤ 90′)

 Phone also talks DIRECTLY to: OpenFreeMap (map tiles) | OSRM/FOSSGIS (walking route) | Photon (place search)
 Worker also talks to: Notion (when a user sends "Report a problem", and once a day to delete reports past 12 months)
                       push services of Google, Apple, Mozilla, Microsoft (only to send a reminder the user set; encrypted)
```

The Worker answers on two addresses: the **custom domain** ⓖ `api.projectcodehq.com` (staging: `staging-api.projectcodehq.com`), where its 15 s cache
works and which the app calls since v0.9.5, and the old `patra-bus.patra-bus.workers.dev`, kept for older app versions, where the cache does not work (TEL-435, [WORKER.md](WORKER.md) section 1).

## Where data lives
| Where | What | Notes |
|---|---|---|
| **On the phone only** | Favourites, recents, settings and first-run flags in one blob in `localStorage` ⓖ (`patra-bus:v2`); saved places (`patra-bus:places`); a "location worked before" flag (`patra-bus:loc-granted`). Details: [FRONTEND.md](FRONTEND.md) section 5 | "Delete all" in Settings clears all three; only a "no" to the anonymous counts stays (TEL-498). |
| **On the phone, never stored** | Your live GPS location | Only the flag "permission granted" is saved. The coordinates are never sent to our Worker or put in a link. On a cold start the app may open the nearest stop (TEL-365): that stop's code then goes to the Worker with the card's usual requests and is in the app's URL. |
| **Cloudflare KV** ⓖ | Citybus token per city (`token/{city}`), daily report counter (`report-day/{date}`), short fallback cache (`memo/…`, 60 s) | Token expires every 48 h. A timer in the worker (cron trigger, every 10 min, TEL-149) renews it when under 6 h are left; a request still fetches it if none is stored, in the last 5 min before expiry, or after a 401/403. The KV entry expires with the token, so `null` on `/health` means the timer is broken (the health check alerts). |
| **Cloudflare Durable Objects** ⓖ | **`Stats`**: delay statistics (last 200 samples per route + stop), read by the app. **`Reminder`** (TEL-488, migration `v5`; the old push classes were deleted with their data by `v4`, TEL-256): one object per city with the arrival reminders, each a push subscription (endpoint and keys) with `{city, stop, route, minutes}` | No place names or coordinates are stored. A reminder is deleted when sent, cancelled, refused by the push service or 90 minutes old, and is never logged or linked to the counters (CLAUDE.md rules 4 and 6). `Counters` is in the next row. |
| **Cloudflare Durable Object `Counters`** ⓖ | Anonymous daily totals: one number per (Athens day, metric, city), e.g. "3 feedback reports from Patras on 2026-10-25". Measured by the app (6 metrics, through `POST /api/count`) and by the Worker itself (`feedback` after a forwarded report, plus 4 data-quality metrics: calls to citybus.gr, failures, live/scheduled arrivals sent, counted only on a cache MISS, in one Durable Object request per MISS; the app can never send these). The device keeps only that it already sent each metric, inside the `patra-bus:v2` blob (markers `usageDay`, `usageWeek`, `usageMonth`, `usageNew`, `usageInstall`), so "Delete all" clears them too. Details, the full metric list, Settings/GPC/preview rules: [WORKER.md](WORKER.md) section 8 and CLAUDE.md rule 4. | No IP, device id, user id, stop, line or free text are ever stored; an app request can only add 1 to a row; the Worker's data-quality metrics add amounts (at most 1,000 per row per request). Counting is best effort and never blocks the request it rides on. Read only through the private page `GET /stats` → `GET /api/admin/counts` with `Authorization: Bearer <STATS_TOKEN>` (Cloudflare secret; 401 wrong token, 429 after 3 wrong tries / 10′ per IP in memory, 503 without the secret; no CORS header, `no-store`, token never in a URL; `worker/src/admin.js`, TEL-195). |
| **GitHub repo** | Stops, lines, routes (`web/data/`), all code | Public. Secrets are never committed. |
| **Notion** | Problem reports a user chose to send | Via the Worker, which moves them to Notion's trash after 12 months (TEL-504). |

Third-party services (free, no key). Credits: Settings → Σχετικά lists OpenStreetMap, OpenFreeMap, MapLibre, OSRM / FOSSGIS, Photon, Overture Maps and citybus.gr; the map shows the OpenFreeMap / OpenStreetMap attribution behind its (i) button:
- **OpenFreeMap**: map pictures. The phone fetches them directly.
- **OSRM / FOSSGIS**: walking time and route. Receives the start and end point of a walk from the phone (about 1 m precision): the walk to a stop and the walking legs of a trip. It also sees the site's address (origin only) as the Referer, the same for everyone (TEL-459); the contact email is in Settings → Σχετικά.
- **Photon (komoot)**: searching for places by name. Receives your typed text and a rounded location (about 1 km).
- **citybus.gr**: the real bus data. Only the Worker (and the maintenance scripts) talk to it.

## Where to find things
| Feature | Main files |
|---|---|
| Live arrivals on a stop | `web/js/arrivals.js` (live vs scheduled, shared with Worker), `api.js`, `arrivals-view.js` |
| Token, proxy, 15 s cache | `worker/src/index.js`, `worker/src/routes.js` |
| Stops, lines, routes data | `scripts/fetch-static.mjs`, `scripts/build-routes.mjs`, `web/data/`, `web/js/data.js` |
| Map | `web/js/map.js` |
| Houses OpenStreetMap lacks | `web/data/houses/`, `addHouses()` in `web/js/map-style.js`, `scripts/build-houses.mjs` |
| Places OpenStreetMap lacks outside the centre | `web/data/places/`, `addPlaces()` in `web/js/map-style.js`, `scripts/build-places.mjs` |
| Place search | `web/js/geocode.js`; house numbers: `web/js/addresses.js`, `scripts/build-addresses.mjs`; street names and typing mistakes: `web/js/streets.js`, `web/js/fuzzy.js`, `scripts/build-streets.mjs`; both files for Corfu: `scripts/build-search.mjs`; known places: `web/js/landmarks.js`, `scripts/build-landmarks.mjs`, `scripts/landmark-names.json` |
| Trip planner A → B (beta) | `web/js/trip.js`: direct and one-transfer trips as plain data, no network and no screen; imports only `geo.js` (TEL-290, TEL-292). Not yet wired into a screen |
| Reminders | Worker: `worker/src/webpush.js` (encryption, VAPID), `worker/src/reminder.js` (Durable Object `Reminder`), `pushRoute` in `worker/src/index.js` (TEL-488). None in the app yet (`notify.js` removed in TEL-351; the new app side is TEL-489/490) |
| Vehicle page (one bus as a timeline) | `web/js/bus-view.js` |
| Saved places (home, work) | `web/js/places.js`, shown in Settings; nothing else reads them yet |
| Anonymous counts | `web/js/usage.js`, `worker/src/counters.js`, `worker/src/index.js` (app metrics, data-quality counting on upstream calls), `worker/src/admin.js` (private `/stats` page) |
| First-run setup and testers' welcome | `web/js/setup.js`, `web/js/welcome.js` |
| Delay statistics | `worker/src/stats.js` |
| Offline app shell and runtime map cache | `web/sw.js` |
| Problem report | `web/js/report-view.js`, `worker/src/report.js` |
| Storage on the phone, settings | `web/js/store.js`, `settings-view.js` |
| Cities (Patras, Corfu) | `web/js/cities.js`, `docs/MULTI-CITY.md` |
| Greek / English text | `web/js/i18n.js`, `i18n-en*.js` |
| Deploys and checks | `.github/workflows/`: `pages.yml`, `worker-deploy.yml`, `test.yml`, `lighthouse.yml`, `merge-window.yml`, `health-check.yml`; `worker/wrangler.toml` (Worker settings) |

## Same-bus rules (TEL-145)
When the same bus shows up twice for a stop (once live, once scheduled), `dropScheduledDuplicates` in `web/js/arrivals.js` hides the scheduled one with two rules: **A** = same `vehicleCode`, **B** = same line and arrival time within 60 s. Rule B can hide a second real bus of the same line. A scheduled watcher looked for real pairs to decide if rule A is enough; it was removed in TEL-277 (it no longer fed anything we ship, and it made live calls to citybus.gr every 30 min). Both rules stay. Its findings are on the issue "Same-bus watch (TEL-145)".

## Fragile points
- **Token scraping.** The Worker finds the token by looking for the text `const token = '…'` in the citybus.gr web page. If they change that page, every live request fails ("token not found") until we fix the code.
- **Unofficial API.** We use only three citybus endpoints and must never poll faster than every 15 s per stop. They can change or block us without notice.
- **Stop order is guessed.** The order of stops on a route is inferred, not official; 10 of 80 Patras routes have low confidence (Corfu: none of 55).
- **Stale static data.** Stops/lines/routes are committed files. If the city changes a stop, the app shows old data until someone runs `npm run fetch-static` and merges.
- **One production Worker, one staging Worker.** Web previews (and the live site) still call the production Worker `patra-bus`. Worker changes are tried first on **staging** ⓖ: a second Worker `patra-bus-staging` with its own KV, Durable Objects and secrets (`[env.staging]` in `worker/wrangler.toml`), deployed from any branch by the Action **Worker deploy** (target `staging`), and by itself after a merge to `main` that touches the Worker. Production is deployed only by the same Action from a published GitHub **Release** ⓖ (a tag like `v0.9.1`), after Kostas approves it in the GitHub **Environment** ⓖ `production`; the site on GitHub Pages changes on the same Release (TEL-211). Nobody deploys from their own computer. A forgotten approval still leaves the Worker behind the web files.
- **Free plan limits are per account, shared by staging and production** (checked 2026-10-28 in Cloudflare's docs): 100,000 Worker requests/day, KV 1,000 writes/day and 100,000 reads/day, Durable Objects only SQLite-backed (100,000 requests/day), 100 Workers per account. Heavy testing on staging eats production's daily quota. Web previews (Workers Builds, project `patra-bus-dev`): 3,000 build minutes/month, 1 build at a time, 20′ timeout; static files are free and unlimited.
- **Rate limits are per server instance** (in memory), not global: a brake, not a wall.
- **Public servers.** OSRM, Photon and OpenFreeMap are free community services with fair-use rules; they can slow down or block heavy use. UNVERIFIED whether our usage is inside their limits at larger scale.
- **Cache inside Durable Objects** is believed unreliable, so a short KV copy is used as backup (`cachedBody` in `worker/src/index.js`). UNVERIFIED in production. The `Reminder` object turns that backup off (`kv: false`), so it can never spend KV's daily writes; whether its live calls share the worker's 15 s cache is checked on staging (TEL-488).

## More detail
- [FRONTEND.md](FRONTEND.md): how `web/` is built: router, views, modules, device storage, service worker.
- [WORKER.md](WORKER.md): the Cloudflare Worker, its routes, Durable Objects and secrets.
- [UPSTREAM-API.md](UPSTREAM-API.md): the citybus.gr endpoints we use and what they return.
- [CI-AND-DEPLOY.md](CI-AND-DEPLOY.md): workflows, previews, deploys and the merge window.
- [TESTING.md](TESTING.md): unit and smoke tests, fixtures.
- [DESIGN.md](DESIGN.md): motion and material rules for the UI.
- [MULTI-CITY.md](MULTI-CITY.md): how Patras and Corfu share one app.
- [WORKFLOW.md](WORKFLOW.md): how we work on cards and sessions.
- [GLOSSARY.md](GLOSSARY.md): the ⓖ words explained.
- [archive/ARCHITECTURE-rounds-1-4.md](archive/ARCHITECTURE-rounds-1-4.md): old module contracts from the first build rounds (history, partly wrong today).
