# Telematica (repo `patra-bus`)

PWA with live city-bus arrivals for **Patras and Corfu**, on top of the citybus.gr API. Its point: it tells **live**
vehicles apart from **scheduled** departures (the official site shows them the same). Frontend: vanilla JS in `web/`.
API: a Cloudflare Worker in `worker/` that proxies and caches citybus.gr, so the token never reaches the browser.
The repo, worker, localStorage key and cache names stay `patra-bus`.

## Team and areas
Three people, each running Claude Code. See who runs this session (`git config user.name`) and work only in that
person's area. If a change needs a file in another area, say so and ask first, or propose a separate card.

| Who (GitHub) | Area | Deploy |
|---|---|---|
| Kostas (`CostGal`) | `web/`, review of every PR, holder of the production secrets | staging; approves production |
| Amarildo (`ksainis2002-coder`) | `worker/`, data scripts (`fetch-static`, `build-routes`, `record-fixtures`), new features | staging, never production |
| Fanis (`fanistsob2001`) | `.github/`, `tests/e2e/` infrastructure, `.claude/` (skills, mods), feedback and metrics | staging, never production |

Kostas is code owner of everything (`.github/CODEOWNERS`). Three `web/js` files are also imported by the worker
(`arrivals.js`, `cities.js`, `report.js`): a merge that changes them (or `route.js`, which the deploy
workflow also watches) redeploys the staging worker (production follows at the next Release), so a change to them
touches Amarildo's area as well as Kostas's.

## Hard rules
Code and docs cite these by number ("CLAUDE.md rule 4"), so the numbers stay as they are.
1. **`main` is protected.** No push to `main`; everything lands by PR. Only Kostas merges. Claude merges only in
   Kostas's own session, when he says "merge" in chat for that PR and its checks have passed. In any other session, never.
   One exception (Kostas, 2026-12-09, TEL-479): in Kostas's own Slack check, Claude may approve and merge a PR alone
   only when it changes `.md` docs only (no code, no workflow, not this file), all checks are green and its review
   found nothing. Anything else waits for Kostas's "merge".
2. **One branch per card:** `<who>/TEL-<id>-<slug>`, inside this repo (no fork). `<who>` writes the code: `claude`,
   `kostas`, `amarildo` or `fanis` (e.g. `claude/TEL-210-stats-cache`). The id comes from the Notion card: no card, no branch. Big releases: branch `dev`, see `docs/CI-AND-DEPLOY.md` §14.
3. **Every text the user sees exists in Greek and English.** Greek is the key in `t()`/`tn()`/`N_()` (`web/js/i18n.js`);
   English goes in `web/js/i18n-en.js` or `i18n-en-<feature>.js`. `npm run check:i18n` must pass.
4. **No analytics, telemetry or tracking:** no third-party scripts, no fingerprinting, no beacons. Diagnostics leave the
   device only through the «Αναφορά προβλήματος» form, when the user sends it, and only what the form showed them first.
   One exception (Kostas, 2026-10-25, extended 2026-11-25, TEL-393): the anonymous daily counters of
   `worker/src/counters.js`: one number per day × metric × city, with no IP, device id, user id, stop or line code, or
   free text. The app sends only `{metric, city}` to `POST /api/count`: `open` at most once a day per device,
   `active_week` at most once a week (Monday to Sunday, Athens time), `returned_week` once a week, on the first open of
   a week, only when the device also sent `active_week` the week before, and `active_month` at most once a calendar month
   per device, `new_device` once, the first time the app ever opens on that device, and `install` once, the first time
   it opens as an installed app. The device remembers only that it already sent each one. Off by default (Kostas,
   2026-12-22, TEL-501): nothing is sent until the user answers «Ναι» to the one question the app asks, or switches it on
   in Settings. No answer counts as «Όχι» and the app does not ask again. Nothing is sent either when the browser sends
   Global Privacy Control. Previews and localhost are not counted. The
   worker counts by itself, from requests it already serves and only when it really calls citybus.gr (a cache miss):
   `feedback`; `upstream` (live calls to citybus.gr), `upstream_fail` (calls that failed or timed out), `live_arr` and
   `sched_arr` (arrivals it returned as live or as scheduled). These carry nothing from the device, so the Settings
   switch does not apply to them. `push` adds 1 per notification sent (see Push below). Only Kostas and Amarildo see the totals
   (`/stats` on the worker, secret `STATS_TOKEN`; Kostas, 2026-11-30, TEL-416). The same totals go once a week (and on demand) to a private Slack channel with only the two of them; Claude
   reads them there when one of them asks and never holds `STATS_TOKEN`, and the public Actions log shows no number
   (Kostas, 2026-12-07, TEL-466). A new metric or field needs this rule updated first.
   Rate limit (TEL-402): the worker uses the request's IP only to limit requests: as the key of Cloudflare's Rate
   Limiting (`/api/report`, `/api/count`, `/api/push/*`), and in a list in the memory of one running copy of the worker
   (`/api/report`, `/api/count`, `/api/push/*`, `/api/admin/counts`), which keeps an IP while it has a request in the last 10 minutes
   and drops it at the next check after that, or when that copy stops. It does not store it anywhere else, count it or
   write it to logs, KV or Notion.
   Push (Kostas, 2026-12-13, TEL-449): when the user sets an arrival reminder or a get-off alert, the app sends our worker a Web Push subscription (endpoint and keys) with {city, stop, route, minutes} for a reminder, or {city, destination stop, route, vehicleCode} for a get-off alert. This is the only device identifier the worker ever holds. Each is one-off: a reminder sends one notification, and a get-off alert also one (Kostas, 2026-12-24): either «you get off soon», only when the worker is sure where the bus is, or «don't wait for an alert», when it no longer is; never both, and nothing repeats. The worker keeps it in the Durable Object `Reminder` only until it is sent, the user cancels it, or 90 minutes pass, whichever comes first, and then deletes it. It is never stored anywhere else, never linked to the counters, and nothing of it is written to logs, KV or Notion. The payload is encrypted; the push service (Apple, Google, Mozilla) sees only that a message was sent. `/api/push/*` is rate-limited by IP like `/api/count`. The `push` counter adds 1 per notification sent (day × city), nothing else.
5. **Attributions stay visible:** OpenFreeMap / © OpenStreetMap, OSRM / FOSSGIS, Photon / komoot and citybus.gr in
   Settings (`settings-view.js`), and the map's own credit on the map (`AttributionControl` in `map.js`).
6. **The user's location stays on the device.** It is not sent to our worker, not stored (localStorage holds only the
   flag `patra-bus:loc-granted`), and not put in an app URL, share link, reminder or report. Two exceptions, both
   requests straight from the browser to a third party: **OSRM** (`walk.js`) gets the start and end of a walking leg at
   5 decimals (~1 m): for the walk to a stop and for the walking legs of a trip, and, as the Referer, only the address of the site (origin: no path, query, stop or location), the same for everyone (Kostas, 2027-01-02, TEL-459); **Photon**
   (`geocode.js`) gets the typed text and a `lat`/`lon` bias rounded to 2 decimals (~1 km). A trip's start, when it is
   your location, is never put in the app URL or a share link. One more case (Kostas, 2026-11-22, TEL-365): on a cold
   start at home with location already allowed (or allowed before: TEL-482, the app asks again on open, because iPhone
   forgets the grant; a «no» clears the flag and it stops asking), the app picks the nearest stop on the device (or, TEL-481, the nearest
   favourite within 2 km) and opens its card. Only
   that stop's code leaves the device, in the card's usual live and delay-stats requests to our worker, and it is in
   the app's URL (`#/stop/<code>`). A share or report from that card carries it only when the user sends it. It is not
   saved as a recent. Push (Kostas, 2026-12-13, TEL-449): with a reminder or a get-off alert set, the worker holds the stop's code (for a get-off alert, the destination stop and the bus's `vehicleCode`) with the push subscription until it is sent, cancelled or 90 minutes pass. The user's location is never part of it. For the get-off alert with the app open, the app may compare the device's position with the stops, only when location is already allowed; the position never leaves the device. A new location flow to anyone needs this rule updated first.
7. **No secrets in commits, PRs, issues or comments:** the citybus token, `NOTION_TOKEN`, `NOTION_DB_ID`,
   `VAPID_PRIVATE_KEY`, `STATS_TOKEN`, `SLACK_SIGNING_SECRET`, `ROUTINE_FIRE_TOKEN`, `ROUTINE_FIRE_URL_AMARILDO`, `ROUTINE_FIRE_TOKEN_AMARILDO`. They live as Cloudflare secrets and, locally, in `worker/.dev.vars`
   (gitignored); not in `.dev.vars.example` either.
8. **Every PR follows `.github/pull_request_template.md`** (task id, what changed, phone screenshots, how it was
   checked) and needs the required checks `test` (CI) and `merge-window`. What they do: `docs/CI-AND-DEPLOY.md`.
9. **Every check on a real phone becomes an issue** with the label `device-test`, so Kostas can run them together.
   Whatever cannot be checked locally or in `?demo` (install, GPS/compass, look and motion on the device,
   iPhone/Android) does not stay as a PR checkbox: one issue per group of checks, with prerequisites, steps with URLs,
   the expected result as a checklist, devices, cleanup and the PR link. List: `gh issue list --label device-test`.
10. **Every UI change follows `docs/UI-PROTOCOL.md`** (rules U1…): the PR shows its checklist or says which exception it
   makes and why. If a proposal breaks a rule, say which one (e.g. "breaks U4"). The bypass is for Kostas only ("UI
   bypass" → branch `kostas/ui-exp-*`, label `ui-experiment`, never merged as is). A new rule needs Kostas's approval.

## Also binding
- **Worker deploys** go only through GitHub → Actions → «Worker deploy»: staging from any branch (and by itself after
  a merge to `main`), production only from a published GitHub Release (tag like `v0.9.1`) with Kostas's approval. The
  site changes only on a Release too (`docs/CI-AND-DEPLOY.md`, section 9). No `wrangler deploy` from a computer, not
  even for staging.
- **citybus.gr:** only the three endpoints in `docs/UPSTREAM-API.md` (`/stops`, `/lines`, `/stops/live/{code}`); no
  probing of other URLs. Live is not polled faster than every 15 s per stop (the frontend polls every 20 s, only
  while the page is visible). The API is unofficial and they can block us.
- **Codes are strings** (stop, line, route), with possible leading zeros (`093` ≠ `93`): no conversion to numbers.
  Coordinates `0/0` mean "scheduled" and are not shown or used anywhere.
- **Names:** Title Case for display only; accents come only from the curated dictionary `web/js/accents.js`, never guessed.
- **Frontend stays simple:** vanilla JS ES modules, no build step, no framework. Paths in `web/` are relative (the site
  is served from `/patra-bus/`). A new file in `web/` goes into the SHELL list of `web/sw.js`; `CACHE` there is stamped
  at deploy, so don't bump it by hand. The service worker caches nothing from `/api/` or other origins, except
  OpenFreeMap map assets.
- **Anything the user touches** follows `docs/DESIGN.md`.
- **Slack messages sent by Claude** (Kostas, 2026-12-06, TEL-452) all go to `#08-claude` (`C0CPV707S74`), never to
  another channel. One topic = one thread; its first message starts with the card, e.g. «TEL-435 · Custom domain».
  Every update is a reply in that same thread, not a new message. When the topic is closed, put ✅ on the thread's
  first message. Deploy (`#deploys`) and alert (`#alerts`) messages from GitHub Actions are not Claude's and stay where they are.
  One exception (Kostas, 2026-12-06, TEL-24): the release-notes routine replies in `#02-deploys` (`C0CN0KAC4QZ`), in the
  thread of the «✅ Ιστοσελίδα vX.Y.Z» line of that release, and nowhere else there (`docs/CI-AND-DEPLOY.md` §9).
- **Slack channel names** (Kostas, 2026-12-07, TEL-473) start with a two-digit number, so Slack lists them in order:
  `01-` … `09-`, then `10-`, `11-` … A new channel takes the next free number; a channel keeps its number when renamed.
  Docs name a channel by its number and name (`#08-claude`) and, where Claude posts, by its ID too: an ID never changes.

## How to work
- Plan first: a short plan in plain words, then wait for the OK before editing. One card = one branch = one PR; if the
  work grows past ~3 files or mixes two topics, say so and propose a split.
- Few words. After a change say only: what changed, what to check in the app, the preview link. Details go in the PR
  or the card. Don't watch or comment on CI and GitHub notifications; the person checks and tells you.
- Every commit and PR carries three lines: what changed, why, how it could break.
- What you notice along the way is a finding: note it and make cards at the end; don't fix it in passing.
- Steps for the person come one at a time; wait for the answer. Full rules, Notion and the skills (`/plan-week`,
  `/task TEL-<id>`, `/quick-task`): `docs/WORKFLOW.md`.
- When the session is Kostas's (`git config user.name` = CostGal): write in a dyslexia-friendly way. Few, simple
  words. Short sentences. One step at a time, and say exactly what you need from him. Short lists instead of long
  paragraphs. No tables unless he asks.
- When Kostas writes «κινητό» (e.g. `/task TEL-249 κινητό`), the session runs in phone mode: plan and check go to him
  as pages with buttons. How: `docs/WORKFLOW.md`, «Λειτουργία κινητού».
- New technical terms go in `docs/GLOSSARY.md`. When how the parts connect changes, update `docs/ARCHITECTURE.md`.

## Commands
```
npm install
npm test               # unit tests + Playwright smoke tests (what CI runs)
npm run check:i18n     # every Greek string has its English
npm run dev:web        # static server for web/ on :8080
npm run dev:worker     # the worker locally on :8787
npm run fetch-static   # refresh web/data (stops, lines), then rebuild routes
npm run shots          # screenshots of every screen
```
App: http://localhost:8080/ · demo without the worker: http://localhost:8080/?demo#/stop/1011 (test stop **1011**
`ΠΑΝΕΠΙΣΤΗΜΙΟΥ & ΑΡΕΘΑ`, lines 201, 606, 609). Both dev servers are in `.claude/launch.json` (`web`, `worker`).

## Where to read
None of these is loaded automatically: open the one for your topic before you start.
- Product direction and what Kostas decided about features (read before proposing or refusing one): `docs/DECISIONS.md`
- How the parts connect, where data lives: `docs/ARCHITECTURE.md`
- Frontend (views, modules, storage on the device, service worker, i18n files): `docs/FRONTEND.md`
- Worker (routes, caching, KV, Durable Objects, counters, reports, secrets): `docs/WORKER.md`
- citybus.gr API facts, before touching `worker/`, `scripts/fetch-static.mjs`, `scripts/record-fixtures.mjs` or
  `web/js/arrivals.js`: `docs/UPSTREAM-API.md`
- Cities (Patras, Corfu, adding one): `docs/MULTI-CITY.md`
- Motion, materials, glass, the numbered UI map for reviews: `docs/DESIGN.md`; the UI rules and their checks: `docs/UI-PROTOCOL.md`
- Tests, fixtures, `?demo` modes, screenshots: `docs/TESTING.md`
- CI, merge window, Pages, PR previews, staging and production deploys: `docs/CI-AND-DEPLOY.md`
- First-time setup, local worker, who holds which secret: `CONTRIBUTING.md`
- Notion list, Blocks, sessions and skills: `docs/WORKFLOW.md`
- Terms in plain language: `docs/GLOSSARY.md` (Kostas's study list: `docs/LEARNING.md`)
