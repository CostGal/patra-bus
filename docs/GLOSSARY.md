# Glossary

Technical words used in this project, in plain language. Add new terms in alphabetical order.
"My words:" is for you: rewrite the entry in your own words. If you can't, that term goes to [LEARNING.md](LEARNING.md).

**ADR** (architecture decision record): a one-page note of one decision: what we chose, why, and what it changes, like the minutes of a meeting about a single question.
Where it shows up in Telematica: proposed in Amarildo's Moovit handoff (`/docs/decisions/`); not adopted yet, a finding of TEL-135.
My words:

**Agent-ready**: a mark on a Notion card saying "Claude can do this one on its own"; the other choice, «Θέλει άνθρωπο», means a person has to decide or act. Like a sticker on a box: "anyone can carry this" or "needs two hands and a key".
Where it shows up in Telematica: the `Agent-ready` select on Code Tasks (it replaces `Who does this`: Claude → Agent-ready, Dev → Θέλει άνθρωπο, renamed in Notion after the TEL-201 merge); `/quick-task` sets it (TEL-201).
My words:

**Alarm** (Durable Object alarm): a wake-up call a program sets for itself, like an alarm clock that starts the code at an exact time.
Where it shows up in Telematica: the `Reminder` Durable Object wakes itself every 15 s or more while it has arrival reminders to watch (`worker/src/reminder.js`, TEL-488).
My words:

**All rights reserved**: the default legal state of a piece of work: people may look at it, but copying or using it needs the owner's permission, like a library book you can read but not photocopy and sell.
Where it shows up in Telematica: the repo has no license file, so the code is "all rights reserved"; the founders' proposal (TEL-1) keeps it that way until a lawyer helps decide.
My words:

**API**: a menu of requests one program can make to another, like ordering from a restaurant menu without entering the kitchen.
Where it shows up in Telematica: citybus.gr's API gives bus data; our Worker offers its own API to the app (`worker/src/index.js`).
My words:

**API token**: a secret pass that proves "I'm allowed to ask", like a visitor badge that expires.
Where it shows up in Telematica: the Worker gets the citybus token from their web page and keeps it in KV (`getToken` in `worker/src/index.js`). It must never be in the browser or in git.
My words:

**Authorization header**: a hidden line in a web request that carries a password or token, like an entry card you show at the door instead of writing it on the envelope.
Where it shows up in Telematica: the private stats page sends `Authorization: Bearer <STATS_TOKEN>` to `/api/admin/counts` (`worker/src/admin.js`, TEL-195). The token never goes in the URL.
My words:

**Auto-merge**: a switch on a pull request that says "merge this by yourself as soon as every required check is green", like leaving a letter at the post office to be sent the moment it opens.
Where it shows up in Telematica: inside the merge window Kostas turns it on instead of pressing Merge, and the PR merges by itself at 17:30 (TEL-182).
My words:

**Benchmark**: the same small task, timed and counted on every app, like timing two runners on the same track.
Where it shows up in Telematica: TEL-135 runs 12 tasks (e.g. "next bus at stop 1011") on Moovit, Google Maps and our app; results in Notion.
My words:

**Block**: a group of cards that share one goal, with no dates, like a shelf in a wardrobe: you put together what belongs together and you don't ask "by when".
Where it shows up in Telematica: the Blocks database in Notion (e.g. «B0 · Θεμέλια»); the one with Κατάσταση = Τρέχον is the current one, and the `/block` pane, `/quick-task` and `/plan-week` all read it (TEL-201). It replaced two-week sprints on 2026-10-28.
My words:

**Boot screen** (splash): the short picture an app shows while it starts, like the logo before a film begins.
Where it shows up in Telematica: about 1 s of the logo in motion on a cold start at home (`#boot`, `css/boot.css`, `boot.js`, TEL-255).
My words:

**Bounding box** (bbox): a rectangle on the map given by four edges (west, south, east, north), like the frame you draw in pencil around a city on a paper map.
Where it shows up in Telematica: each city's area in `web/js/cities.js`; `inArea()` in `geo.js` checks a point against it, e.g. to drop a live bus position that lands outside the city (`api.js`); `cityAt()` in `web/js/city-detect.js` uses the boxes to tell which city the user is in (TEL-142).
My words:

**Branch**: your own copy-line of the project where you try changes without disturbing the main version, like a draft next to the final document.
Where it shows up in Telematica: every task gets `<name>/TEL-<id>-<slug>`; `main` is protected (see `CLAUDE.md`).
My words:

**Cache**: a saved copy of an answer so you don't have to ask again, like keeping the bus timetable on the fridge.
Where it shows up in Telematica: the Worker keeps each stop's live answer for 15 s; the phone keeps app files offline (`worker/src/index.js`, `web/sw.js`).
My words:

**Checkout**: a folder on your computer holding a working copy of the project files at one branch, like a photocopy of a book you can scribble on without touching the original. The command `git checkout` is the other meaning: it switches which branch that folder shows.
Where it shows up in Telematica: `C:\dev\patra-bus` is the main checkout; each Claude task works in its own extra one (see Worktree).
My words:

**CI** (continuous integration): a robot that runs the tests automatically on every proposed change, like a spell-checker that runs before anything is published.
Where it shows up in Telematica: GitHub Actions in `.github/workflows/` (tests, Lighthouse, Pages).
My words:

**Clean-room**: learning how a rival product works only by using it and reading public sources, never from its code or private data, like working out a recipe by tasting the dish instead of stealing the chef's notebook.
Where it shows up in Telematica: the rule for all competitor research (TEL-135): no Moovit code, images, keys, endpoints or data in our app or repo.
My words:

**Cliff** (in vesting): a starting hurdle: if you leave before it, you keep nothing; after it, a first chunk unlocks at once, like a gym deal that only starts counting after the first full year.
Where it shows up in Telematica: the founders' proposal (TEL-1) suggests a 12-month cliff inside a 4-year vesting.
My words:

**Cloudflare Worker**: a small program that runs on Cloudflare's computers around the world, so we don't need our own server; like a shop clerk who works at the counter for us.
Where it shows up in Telematica: the `patra-bus` Worker in `worker/` is the go-between for the app and citybus.gr.
My words:

**CODEOWNERS**: a file that says who must look at changes to which folders; GitHub asks that person to review every matching pull request, like a name on a door saying who signs off on the room.
Where it shows up in Telematica: `.github/CODEOWNERS` (`* @CostGal`).
My words:

**Computed style**: the final value the browser uses for a CSS property after every matching rule has had its say, like the bill after all the discounts and extras.
Where it shows up in Telematica: `tests/e2e/ui-protocol.spec.mjs` (TEL-269) reads it (`getComputedStyle`) to check sizes, opacity and transitions against the UI protocol.
My words:

**Concentric corners**: rounded corners that nest like rings of a tree: anything sitting inside a rounded box gets a smaller roundness than the box, so the curves look parallel instead of bumping into each other.
Where it shows up in Telematica: the sheet (28 px) → cards in it (20 px) → blocks inside a card (12 px), from the tokens `--radius-sheet/-card/-inner` in `web/css/tokens.css` (TEL-225).
My words:

**Content-Security-Policy** (CSP): a list the page gives the browser of where it may load code and data from; anything else is refused, like a guest list at the door.
Where it shows up in Telematica: the `<meta http-equiv="Content-Security-Policy">` at the top of `web/index.html` (TEL-123).
My words:

**Contract test**: a test that checks the shape of the answers one program gives another (which fields, which types), not their values, like checking that a form still has the same boxes in the same places before you change the printer.
Where it shows up in Telematica: `tests/worker-contract.test.mjs` checks every field the app reads from the Worker (TEL-213, rules in `docs/WORKER.md` section 12).
My words:

**Copyleft**: a kind of license (GPL, AGPL) that lets anyone use your code but requires their own work built on it to be shared openly too, like a recipe you may cook from only if you publish your own recipe as well.
Where it shows up in Telematica: not used; it is one of the options compared in the founders' proposal (TEL-1).
My words:

**CORS**: a browser rule about which websites may read answers from another website, like a doorman with a guest list.
Where it shows up in Telematica: `ALLOWED_ORIGIN` in `worker/wrangler.toml` and `worker/src/origin.js` list the sites allowed to call our Worker.
My words:

**CRLF / LF** (line endings): the invisible mark at the end of each line of text. Windows writes two characters (`\r\n`, CRLF), Linux and macOS write one (`\n`, LF), like two keyboards that put a different hidden mark when you press Enter.
Where it shows up in Telematica: git on Windows checks files out with CRLF, so a test that searches for text across two lines must ignore the `\r` (`read()` in `tests/setup.test.mjs`, TEL-194).
My words:

**Custom domain**: our own web address (like `api.projectcodehq.com`) pointed at a Cloudflare Worker, instead of the free `….workers.dev` address Cloudflare gives every Worker; like a shop moving from a stall number in a market to its own street address.
Where it shows up in Telematica: the API worker answers on `api.projectcodehq.com` (staging: `staging-api.projectcodehq.com`) because the Cache API only works there, not on `workers.dev` (TEL-435, `routes` in `worker/wrangler.toml`, `docs/WORKER.md` section 1).
My words:

**Deduplication**: finding two entries that are really the same thing and keeping only one, like crossing out a name written twice on a guest list.
Where it shows up in Telematica: a scheduled row that is the same bus as a live row is dropped, so only the live one shows (`dropScheduledDuplicates` in `web/js/arrivals.js`).
My words:

**Device emulation**: a desktop browser pretending to be a phone by copying its screen size, pixel density and touch behaviour, like trying on a costume. It matches the layout, not the real hardware.
Where it shows up in Telematica: `scripts/shots.mjs` uses Playwright's device list (iPhone SE, iPhone 15, Pixel 7, iPad Mini); touch feel, push, GPS and speed still need a real phone.
My words:

**Location mode / search mode**: the two modes of the sheet, as in Apple Maps. Search mode is home: the sheet starts with the search. Location mode is when you have picked something (a stop, a line, a bus, a route): the sheet starts with its header and a ✕ back home. Each has the three states low, mid and up, like a drawer that is either "looking for something" or "showing the thing you found".
Where it shows up in Telematica: `docs/DESIGN.md` §4; the stop header (TEL-227) is location mode, home's search (TEL-223) is search mode.
My words:

**Snap point (stop)**: a position a sheet likes to rest at, like the notches of a dimmer switch. A drag ends at the nearest one.
Where it shows up in Telematica: the bottom sheet has three: peek (low), half (mid) and full (up) (`web/js/sheet.js`, TEL-222). The bar you drag it by is the **grabber**.
My words:

**Displacement map**: a picture whose colours tell a filter how far to shift each pixel of what lies behind, like looking through the thick rim of a glass. Browsers can use one inside `backdrop-filter` only in Chrome-based browsers, not Safari.
Where it shows up in Telematica: the lens bend at the edges of the glass UI (`web/js/glass.js`, TEL-83).
My words:

**Durable Object**: a small box of memory on Cloudflare that has an ID and can wake itself up later, like a labelled locker with its own alarm clock.
Where it shows up in Telematica: delay stats (`Stats`) and the daily counters (`Counters`) in `worker/src/`.
My words:

**ES module**: a JavaScript file that declares what it shares (`export`) and what it borrows (`import`), like a kitchen drawer with a label.
Where it shows up in Telematica: all of `web/js/` loads as modules directly in the browser, with no build step.
My words:

**Exception list** (ratchet): a list of known breaks a test lets through for now, which may only get shorter, like a ratchet spanner that turns one way only: a new break fails the test, and so does a listed one that has been fixed but not removed.
Where it shows up in Telematica: `tests/ui-protocol-exceptions.mjs` (TEL-269): what breaks the UI protocol today, per view and rule; empty = UI protocol v1.
My words:

**Failure rate**: of all the calls the worker made to citybus.gr, the share that failed (an error, an empty or broken answer, no token, or no answer in 8 s), like the share of phone calls that did not go through.
Where it shows up in Telematica: next to «Failed calls» on the «Data quality» tab of `/stats`, and its chart per day: `upstream_fail / upstream` (TEL-396).
My words:

**Fallback**: a second way to do something when the first way doesn't work, like taking the stairs when the lift is broken.
Where it shows up in Telematica: the same-bus check tries `vehicleCode` first, then same line + arrival within 60 s (`web/js/arrivals.js`).
My words:

**Fixture**: saved sample data used in tests, like a photo of a situation you can replay anytime.
Where it shows up in Telematica: recorded citybus.gr answers in `tests/e2e/fixtures/` and `web/fixtures/` so tests never use the network.
My words:

**Focus**: the one thing on the screen that is "listening" right now: the field the keyboard types into, or the button that Enter presses. Only one thing has it at a time, like the person holding the microphone in a meeting: everyone can see the others, but only that one is heard.
Where it shows up in Telematica: after every page change `app.js` gives the focus to the sheet's body, so keyboard and screen-reader users start there. In TEL-366 the sheet took that as "show the focused thing" and went all the way up on the first swipe; `sheet.js` now ignores focus on its own body. The search field gets the focus only once the sheet is up (docs/FRONTEND.md).
My words:

**Free plan limits** (Cloudflare): how much the free Cloudflare plan lets the worker do each day (for example 100,000 requests, 1,000 KV writes); past that, those calls fail until the count resets at 00:00 UTC, like a daily data allowance on a phone.
Where it shows up in Telematica: the monthly «Cloudflare usage» check posts how close we came to each limit to Slack #alerts (TEL-25, `docs/CI-AND-DEPLOY.md` section 12).
My words:

**Global Privacy Control (GPC)**: a setting some browsers have that tells every site "don't track me", like a "no junk mail" sticker on a letterbox.
Where it shows up in Telematica: when the browser sends it (`navigator.globalPrivacyControl`), the app sends no anonymous counts at all (`web/js/usage.js`, TEL-197).
My words:

**GitHub Environment**: a named target (`staging`, `production`) in the repo settings that holds its own secrets and can require a named person to approve before a job uses them, like a locked door with its own key and a guard who must nod.
Where it shows up in Telematica: `.github/workflows/worker-deploy.yml`; `production` waits for CostGal's approval, `staging` does not. The site has its own, `github-pages` (`pages.yml`).
Each one can also list which branches and tags may use it; a release runs from a tag, so the tag pattern `v*` must be allowed there (TEL-211).
My words:

**Gentlemen's agreement**: a promise made on trust, with no legal force, like shaking hands on a deal.
Where it shows up in Telematica: the temporary founders' arrangement between Kostas, Fanis and Amarildo until a lawyer writes a real agreement (TEL-1).
My words:

**Geocoding**: turning a place name into map coordinates, like looking up an address in a phone book.
Where it shows up in Telematica: place search with Photon in `web/js/geocode.js`.
My words:

**GitHub Pages**: free hosting for a website's files straight from a GitHub repo, like a noticeboard that always shows the latest posted sheet.
Where it shows up in Telematica: it serves the `web/` folder at costgal.github.io/patra-bus (`.github/workflows/pages.yml`); a new sheet goes up only when a Release is published (TEL-211).
My words:

**GITHUB_TOKEN**: a temporary key GitHub hands to each Action run, which opens only what the workflow's `permissions:` list allows, like a one-day visitor pass limited to certain rooms.
Where it shows up in Telematica: `.github/workflows/merge-window.yml` uses it (permission `statuses: write`) to set the `merge-window` check; nothing is stored.
My words:

**GraphQL Analytics API**: Cloudflare's way to ask for usage numbers with one written question that lists exactly which numbers you want, like filling in an order form instead of browsing the whole shop.
Where it shows up in Telematica: `scripts/cf-usage.mjs` asks it for the last 30 days of requests, KV and Durable Objects usage, with a read-only token (TEL-25).
My words:

**Glassmorphism** (backdrop blur): a see-through panel that blurs whatever lies behind it, like frosted glass in front of the map. The blur costs work from the phone's graphics chip, more so on cheap Android phones.
Where it shows up in Telematica: the floating search bar and bottom sheet (`.material` in `app.css`); the fuller glass look is in `css/glass.css` (TEL-83).
My words:

**Glyphs** (map glyphs): ready-made shapes of letters that the map draws with, like a box of stencils, one per letter. They come in files of 256 letters each.
Where it shows up in Telematica: our Manrope map labels, in `web/fonts/` (TEL-361). Every file must exist, even the empty ones: if one fails to load, MapLibre drops all the labels of that map tile.
My words:

**Hash router**: showing different screens depending on the part of the address after `#`, like page tabs in one book.
Where it shows up in Telematica: `#/stop/1011`, `#/favorites`, `#/settings` (`web/js/app.js`, `route.js`).
My words:

**Headless browser**: a real browser that runs without a visible window, so a script can open pages and take screenshots, like a robot using the browser for you.
Where it shows up in Telematica: Playwright runs Chromium this way for the smoke tests and for `npm run shots`.
My words:

**Headway**: how often buses of one line pass a stop, like the "every 15 minutes" on a timetable.
Where it shows up in Telematica: when the second bus of a change is not listed yet, `trip.js` uses the gap between the listed buses to show "wait up to about N′" (TEL-292).
My words:

**Health check**: a small address a service answers with "I'm alive, and this is my state", like a nurse who takes your pulse before the doctor comes in.
Where it shows up in Telematica: `GET /health` of the Worker (`worker/src/index.js`) returns `ok`, the time and `tokenExp` per city. The «Health check» workflow (TEL-428) reads it every 10 min, with other checks, and posts to Slack #alerts when something breaks (`docs/CI-AND-DEPLOY.md` section 11).
My words:

**Honeypot**: a hidden form field that humans never fill but spam robots do, like a bowl of candy that only thieves reach for.
Where it shows up in Telematica: the `hp` field in the problem report (`web/js/report.js`, `worker/src/report.js`).
My words:

**Hook** (SessionStart hook): a command Claude Code runs by itself at a fixed moment, like a checklist taped inside the project folder that gets done every time the folder is opened.
Where it shows up in Telematica: `.claude/settings.json` runs `scripts/session-start.mjs` when a session starts; it runs `npm ci` when `node_modules` is missing (a new worktree), and in a cloud session it also installs Chromium.
My words:

**i18n** (internationalisation): preparing an app so text can be shown in several languages, like menus printed in two languages.
Where it shows up in Telematica: Greek text is the key, English lives in `web/js/i18n-en*.js`; `npm run check:i18n` checks it.
My words:

**IKE** (Ιδιωτική Κεφαλαιουχική Εταιρεία, a Greek private limited company): a company type where the owners risk only what they put in, like a fence around their personal savings.
Where it shows up in Telematica: the likely permanent legal form for the software company (TEL-1); nothing is registered yet.
My words:

**Interpolation**: guessing a missing value from the known ones on each side, like guessing house 15 sits halfway between 11 and 19.
Where it shows up in Telematica: considered for house numbers missing from OpenStreetMap (TEL-287 research); low value today, since most streets have zero or one known number.
My words:

**Itinerary**: one complete way to get from A to B, made of legs one after the other, like a printed travel plan: walk, bus, walk.
Where it shows up in Telematica: each result of the trip planner (`web/js/trip.js`, TEL-290); at most 3 per search.
My words:

**JWT** (JSON Web Token): a signed pass with an expiry time written inside, like a concert wristband with a printed date.
Where it shows up in Telematica: the citybus token is a JWT valid 48 h; the Worker reads its expiry (`jwtExp` in `worker/src/index.js`).
My words:

**Κολλημένο** (stuck): a card that has been In progress or In review for more than 7 days, like a loaf you forgot in the oven.
Where it shows up in Telematica: a formula in Notion; the `/block` pane and `/plan-week` compute it themselves from `Started on`, because the formula can't be read with SQL (`isStuck` in `.claude/skills/tel-sprint/hooks/register.tsx`, TEL-201).
My words:

**KV** (key-value store): a giant list of labels and values, like a coat-check: hand over a label, get your coat back.
Where it shows up in Telematica: Cloudflare KV holds the citybus tokens and the daily report counter (`worker/wrangler.toml`).
My words:

**Leaver** (good leaver / bad leaver): someone who leaves the company. A good leaver keeps what they already earned; a bad leaver loses part of it, like leaving a job with notice versus walking out mid-shift.
Where it shows up in Telematica: the founders' proposal (TEL-1) defines both cases for vesting.
My words:

**Leg**: one piece of an itinerary done one way, on foot or on one bus, like one stage of a relay race.
Where it shows up in Telematica: `trip.js` builds walk and bus legs; the walking legs may ask OSRM for the real route (CLAUDE.md rule 6).
My words:

**License**: a text that tells everyone what they may do with your code, like a sign in a park ("you may walk", "no picking flowers"). Permissive licenses (MIT, Apache-2.0) allow almost anything; copyleft ones (GPL) require sharing back; with no license, nobody has permission.
Where it shows up in Telematica: the repo has none; MapLibre, OpenFreeMap and the other third-party parts keep their own licenses and credits.
My words:

**Live share**: of all the arrivals the worker sent to the app, the share with a real bus on the map (live); the rest came from the timetable only (scheduled). Like the share of trains on a station board that show their real position, not just the timetable.
Where it shows up in Telematica: the first card of the «Data quality» tab on `/stats`: `live_arr / (live_arr + sched_arr)`, worked out in the page; 0 / 0 shows «—» (TEL-396).
My words:

**localStorage**: a small notebook the browser keeps on your device for a website, like a sticky note only you can read.
Where it shows up in Telematica: favourites, settings and places in `patra-bus:v2` (`web/js/store.js`).
My words:

**Manifest** (web app manifest): an ID card that tells the phone the app's name, icon and colours so it can be installed, like a name tag.
Where it shows up in Telematica: `web/manifest.webmanifest`.
My words:

**MapLibre GL**: a free code library that draws interactive maps, like a drawing kit that already knows how to draw roads.
Where it shows up in Telematica: `web/js/map.js`, with the library stored in `web/vendor/maplibre-gl/`.
My words:

**Merge window**: the hours when merging into `main` is allowed; outside them a required check stays yellow and the Merge button is locked, like a shop that only takes deliveries after closing time.
Where it shows up in Telematica: closed on weekdays 08:30–17:30 Athens time, holidays in the repo variable `MERGE_WINDOW_HOLIDAYS` (`.github/workflows/merge-window.yml`, TEL-182).
My words:

**Migration** (Durable Object migration): a note in `worker/wrangler.toml` telling Cloudflare that a new kind of Durable Object now exists, like registering a new shelf in a warehouse before you put boxes on it.
Where it shows up in Telematica: the `[[migrations]]` blocks `v1`–`v5` in `worker/wrangler.toml` (`v3` adds `Counters`, TEL-193; `v4` deletes the old push classes, TEL-256; `v5` adds a new `Reminder`, TEL-488).
My words:

**Mod** (Claude Code plugin): a small add-on that changes how Claude Code itself looks or behaves, like a phone case with a pocket for your cards.
Where it shows up in Telematica: `.claude/skills/tel-sprint/` draws the «Block» pane with your open TEL cards of the current Blocks from Notion (there can be two) (`/block` refreshes it; `/sprint` is kept as an alias).
My words:

**node_modules**: the folder where `npm` puts every package the project uses, like the toolbox under the desk. It is never in git: `npm ci` fills it again from `package-lock.json`, so it can be deleted without losing anything.
Where it shows up in Telematica: each new checkout or worktree starts without it, so the SessionStart hook runs `npm ci` before the tests can run.
My words:

**npm ci**: installs the packages exactly as `package-lock.json` lists them, like stocking a new desk with exactly the tools on the old desk's list.
Where it shows up in Telematica: the CI runs it, and the SessionStart hook (`scripts/session-start.mjs`) runs it when a session starts without `node_modules`.
My words:

**Or-opt** (moving one stop): a repair for an ordered list: take one item out and put it where the total path is shortest, like noticing one letter in the wrong pile and moving just that one.
Where it shows up in Telematica: `scripts/build-routes.mjs` (`repairOrder`, TEL-439) moves a stop the OSRM trip put in the wrong place, but only if the road gets shorter too; `tests/route-detour.test.mjs` lists the routes that still have one.
My words:

**OSRM**: a free service that works out walking or driving routes, like asking a local for directions.
Where it shows up in Telematica: walking time to a stop (`web/js/walk.js`), via the FOSSGIS server.
My words:

**Parity matrix** (feature matrix): a table with features down the side and "them vs us" across, like the spec sheets of two phones side by side.
Where it shows up in Telematica: TEL-135 compares 40+ Moovit features with ours and marks each one Learn, Beat or Skip (in Notion).
My words:

**Playwright**: a tool that opens a real browser by itself and clicks through the app, like a robot tester.
Where it shows up in Telematica: smoke tests in `tests/e2e/` (`npm run test:e2e`).
My words:

**Preview deploy**: a temporary copy of the site for one proposed change, so you can try it before it is merged, like a fitting room.
Where it shows up in Telematica: Cloudflare Workers Builds gives each PR its own address (project `patra-bus-dev`, `wrangler.jsonc`).
My words:

**Proxy**: a middleman that asks for you and passes the answer back, like a personal assistant who makes the phone call.
Where it shows up in Telematica: the Worker is a proxy in front of citybus.gr so the token never reaches the phone.
My words:

**Pull request (PR)**: a request to merge your branch into `main`, with room for others to review it, like handing in a draft for a teacher's comments.
Where it shows up in Telematica: `.github/pull_request_template.md`; only Kostas merges.
My words:

**Push subscription**: the address of one phone's notification inbox, which a server uses to send it a message, like a postal address for notifications.
Where it shows up in Telematica: the app sends one with each arrival reminder; the worker keeps it at most 90 minutes in the `Reminder` Durable Object (TEL-488, CLAUDE.md rules 4 and 6).
My words:

**PWA** (progressive web app): a website that can be installed and work like an app, even partly offline, like a bookmark with superpowers.
Where it shows up in Telematica: the whole `web/` folder (`manifest.webmanifest`, `sw.js`).
My words:

**Rate limit**: a cap on how many requests are allowed in a time window, like "one coffee per person per minute".
Where it shows up in Telematica: 15 s minimum between live requests per stop; per-IP limits on reports and counters (`worker/src/index.js`).
My words:

**Registry**: the one central list where every item has exactly one entry and a permanent number, like a town's register of residents.
Where it shows up in Telematica: `scripts/ui-map.mjs` lists every UI element with its ID (S7) and nick (countdown) for the UI map and the explorer (TEL-198, TEL-230).
My words:

**Release** (GitHub Release): a named, numbered snapshot of the code that someone publishes on purpose, like printing a new edition of a book instead of handing out every page as it is written. A draft is not published yet; a pre-release is a trial edition.
Where it shows up in Telematica: users get a change only when a Release with a tag like `v0.9.1` is published; then `pages.yml` and `worker-deploy.yml` run (TEL-211, `docs/CI-AND-DEPLOY.md` section 9). A pre-release deploys nothing.
My words:

**Required check**: a test or status that must be green on a pull request before GitHub lets anyone merge it, like a signature a form needs before it is accepted.
Where it shows up in Telematica: `test` (the test suite) and `merge-window` (the merge hours) are required on `main`.
My words:

**Rollback**: putting the previous working version back after a bad release, like putting the old poster back up when the new one has a mistake.
Where it shows up in Telematica: run Pages and Worker deploy by hand from the older tag (`docs/CI-AND-DEPLOY.md` section 9).
My words:

**Ruleset** (branch protection): rules GitHub enforces on a branch, such as "only through a pull request" or "needs one approval", like house rules pinned at the entrance.
Where it shows up in Telematica: `main` needs a PR, the `test` and `merge-window` checks and Kostas's approval (he merges his own PRs through the ruleset's PR-only bypass); no force push, no direct push.
My words:

**Scheduled workflow** (cron): a GitHub Action that starts by itself on a timetable, like an alarm clock that rings every 30 minutes. It only runs from the `main` branch.
Where it shows up in Telematica: `.github/workflows/health-check.yml` (`schedule:` with a `cron:` line, every 10 minutes).

**Cron trigger** (Cloudflare): the same alarm clock, but for the worker: Cloudflare starts it by itself on a timetable, with no user request.
Where it shows up in Telematica: `[triggers]` in `worker/wrangler.toml`, every 10 minutes, to renew the citybus token before it expires (TEL-149).
My words:

**Secret** (Cloudflare secret): a private value stored on the server and hidden from the code in git, like a safe's combination.
Where it shows up in Telematica: `NOTION_TOKEN`, `NOTION_DB_ID`, `STATS_TOKEN`; locally in `worker/.dev.vars` (ignored by git).
My words:

**Secret scan** (gitleaks): a robot that reads every commit looking for passwords and keys, like a security guard checking every bag at the exit, including old ones.
Where it shows up in Telematica: the `test` job in `.github/workflows/test.yml`, allowlist in `.gitleaks.toml`.
My words:

**Selector** (CSS selector): the "address" that tells the browser which elements of the page we mean, like a street and house number (`.atile-badge` = every element with that class).
Where it shows up in Telematica: the CSS files, and the `sel` of each entry in `scripts/ui-map.mjs`; when the app's markup changes, a selector can stop matching and the legend shows "—".
My words:

**Service worker**: a helper script the browser runs in the background for a site, like a doorman who answers for you when you're out.
Where it shows up in Telematica: `web/sw.js` keeps the app working offline.
My words:

**Skill** (slash command): a saved set of instructions Claude Code loads when you type its name, like a recipe card you hand the cook.
Where it shows up in Telematica: `/plan-week` and `/task TEL-<id>` in `.claude/skills/`, both following `docs/WORKFLOW.md`.
My words:

**sessionStorage**: like localStorage, but the note is thrown away when the tab or the app is closed.
Where it shows up in Telematica: `patra-bus:boot`, so the boot screen shows once per start and not after a reload (TEL-255).
My words:

**Specificity** (CSS): how CSS picks a winner when two rules set the same thing on one element: the more precise rule wins, and between two equally precise ones the later one wins, like two notes on the fridge where the more detailed one counts, or else the newer one.
Where it shows up in Telematica: in TEL-268, moving the `.g-circle` rules into `css/ui-kit.css` (which loads later) let them beat `.stopv .btn.round .icon`, and the stop card's icons went from 22 px to the 20 px of rule U3.
My words:

**SQLite**: a tiny database stored in a single file, like a spreadsheet with strict columns.
Where it shows up in Telematica: the storage inside each Durable Object (`new_sqlite_classes` in `worker/wrangler.toml`).
My words:

**Staging**: a full copy of the server that only the team uses, with its own data and keys, where a change is tried before real users get it, like a dress rehearsal on the real stage before opening night.
Where it shows up in Telematica: the Worker `patra-bus-staging` (`[env.staging]` in `worker/wrangler.toml`), deployed by Actions → Worker deploy → staging, and by itself after a merge to `main` that touches the worker (TEL-211).
My words:

**Tag** (git tag): a fixed name stuck on one exact commit, like a bookmark that never moves. A branch moves forward with every commit; a tag stays.
Where it shows up in Telematica: every Release has a tag, `v` and three numbers (`v0.9.1`); production deploys only from such a tag whose commit is in `main` (TEL-211).
My words:

**Static check**: a test that reads the code as text without running it, like a proofreader reading the manuscript before anything is printed.
Where it shows up in Telematica: `tests/ui-protocol.test.mjs` (TEL-269) reads the CSS, `sheet.js` and `index.html` for the UI protocol rules a file can show on its own; `scripts/check-i18n.mjs` is another one.
My words:

**Teardown**: a careful study of a rival product from the outside, screen by screen, like a mechanic looking over a competitor's car without opening the engine.
Where it shows up in Telematica: Amarildo's Moovit teardown and the TEL-135 study (notes in Notion, never in the public repo).
My words:

**Toast**: a small message that slides in at the bottom of the screen for a few seconds and then disappears by itself, like a sticky note that falls off on its own.
Where it shows up in Telematica: `toast()` in `web/js/ui.js`, e.g. "Back online" or the "Switch city?" offer (TEL-142).
My words:

**tokenExp**: the moment the saved citybus token stops working, like the expiry date printed on a visitor badge.
Where it shows up in Telematica: `/health` returns it per city, read from the KV key `token/{city}`; it is `null` when no token is saved (`worker/src/index.js`).
My words:

**Transfer**: getting off one bus and onto another to finish a trip, like changing trains at a station.
Where it shows up in Telematica: the planner allows direct trips or one transfer, no more (`trip.js`, TEL-292); the walk between the two stops is short or none.
My words:

**Transliteration**: writing a word with the letters of another alphabet, like your name in Latin letters on a passport.
Where it shows up in Telematica: the Latin-to-Greek conversion of a search query in `web/js/geocode.js` ("Korinthou" → "κορινθου"), used only for the request to Photon, never shown.
My words:

**TTL** (time to live): how long a saved item stays valid before it is thrown away, like the expiry date on milk.
Where it shows up in Telematica: 15 s for live answers, 24 h for stops/lines, token life in KV (`worker/src/index.js`).
My words:

**UI kit**: one file with the shared building blocks of the look, like a box of Lego pieces every model is built from.
Where it shows up in Telematica: `web/css/ui-kit.css` (TEL-268): the card's round button, wide pill, header row and inset; each view takes them from there.
My words:

**Upsert**: "update the row if it exists, otherwise create it", in one step, like a tally sheet where you add a stroke to a line or start the line if it is new.
Where it shows up in Telematica: the `INSERT … ON CONFLICT … DO UPDATE` that adds 1 in `worker/src/counters.js` (TEL-193).
My words:

**Upstream**: the original source your program depends on, like the river above your mill.
Where it shows up in Telematica: citybus.gr and its REST API.
My words:

**VAPID**: a pair of keys that proves to push services that our server is the one sending a notification, like a signed delivery slip.
Where it shows up in Telematica: the secrets `VAPID_PUBLIC_KEY` and `VAPID_PRIVATE_KEY` and `vapidAuth()` in `worker/src/webpush.js` (TEL-488).
My words:

**vehicleCode**: the ID of one bus trip that citybus.gr sends with each arrival, like a booking number.
Where it shows up in Telematica: it links a bus across stops and views (`#/bus/…`, onboard alerts) and decides whether a live and a scheduled row are the same bus (`web/js/arrivals.js`).
My words:

**Visual viewport**: the part of the page you actually see; when the phone keyboard opens it shrinks, and iOS may slide it to keep the field you type in visible, like a window blind that comes down over the bottom of the window.
Where it shows up in Telematica: `app.js` (search in the sheet: `--kb` and undoing the pan, TEL-223).
My words:

**Vesting**: earning your share of a company step by step over time, instead of owning it all on day one, like getting the office key a month at a time.
Where it shows up in Telematica: the founders' proposal (TEL-1) suggests 4 years with a 12-month cliff for Fanis and Amarildo.
My words:

**Web Push**: the standard way a server sends a notification to a phone even when the app is closed, like a postal delivery to your door.
Where it shows up in Telematica: the arrival reminder (TEL-488): `worker/src/webpush.js` encrypts and sends, `worker/src/reminder.js` decides when.
My words:

**WebKit**: the browser engine inside Safari and every iPhone browser, like the engine block that all iPhone browsers share.
Where it shows up in Telematica: `npm run shots` can render the app with WebKit to get closer to how it looks on an iPhone.
My words:

**Worktree**: a second checkout of the same repo in another folder, on its own branch, like a second desk with its own copy of the file while both desks share one archive.
Where it shows up in Telematica: each Claude session works in its own worktree under `.claude/worktrees/`, so tasks never mix.
My words:

**Wrangler**: Cloudflare's command-line tool for running and deploying Workers, like the remote control for our Worker.
Where it shows up in Telematica: `npm run dev:worker`, `npx wrangler deploy --config worker/wrangler.toml`.
My words:
