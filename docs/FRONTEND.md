# Frontend (`web/`)

How the phone app in `web/` is built and what it keeps on the device. `web/` is Kostas's area; the plain overview is in
[ARCHITECTURE.md](ARCHITECTURE.md). Motion and materials: [DESIGN.md](DESIGN.md). Tests: [TESTING.md](TESTING.md). The Worker:
[WORKER.md](WORKER.md). The citybus.gr API: [UPSTREAM-API.md](UPSTREAM-API.md).

## 1. Ground rules for this folder
- Vanilla JavaScript with ES modules. No build step, no framework, so what is in `web/` is what the browser runs.
- The map is MapLibre GL JS 4.7.1, copied into `web/vendor/maplibre-gl/` (not loaded from a CDN), with OpenFreeMap styles
  (`liberty` for light, `fiord` for dark, `map.js:9-12`).
- On Android the map's canvas is drawn at 1.5 pixels per point at most (`mapPixelRatio` in `platform.js`, TEL-411): it is what
  costs most on cheap phones. iPhone and computers use the screen's own sharpness.
- At rest the app draws nothing: every pulse on the map stops after a few beats (TEL-418, `map-idle.spec.mjs`). An animation
  that repeats for ever keeps the phone drawing at full rate; use one only while something loads.
- The site is served from `/patra-bus/` on GitHub Pages, so every path inside `web/` is relative (`./data/…`, `sw.js`,
  `start_url: "./"`). A path starting with `/` breaks the live site.
- One CSS file and one `i18n-en-<feature>.js` per feature (`css/report.css`, `i18n-en-report.js`), so two people do not edit the
  same file. `i18n-en.js` pulls the per-feature files in (`i18n-en.js:3-5`). The Greek text is the key: `t('Αναζήτηση')`.
  The rule that every visible string has Greek and English is CLAUDE.md rule 3.
- A new file in `web/` must be added to the `SHELL` list in `sw.js:36`, or it is missing offline.
- Content-Security-Policy (TEL-123): a `<meta>` at the top of `index.html` says what the page may load: our own files, the
  API (`api.projectcodehq.com`, `localhost:8787` in dev), OpenFreeMap tiles, OSRM and Photon. A new outside address the app
  calls goes into `connect-src` first. The two inline scripts are allowed by their hash; `tests/csp.test.mjs` prints the new
  hash when one changes, and `tests/e2e/csp.spec.mjs` fails on anything the policy blocks.

## 2. Routing
The router lives in `js/app.js` (`route()`, line 645) with helpers in `js/route.js`. A hash looks like `#/{view}/{arg}?{query}`
with an optional city prefix: `#/corfu/stop/801`.
- No prefix means Patras when the hash points at something (a stop, a line, coordinates), so old links keep working
  (`route.js:43-56`). Bare views such as `#/`, `#/favorites`, `#/settings` open in the saved `settings.city`.
- Links inside the app use `cityHash()`. Anything that leaves the page (share links) uses `shareHash()`, which always adds the prefix.
- The city is chosen once at start by `js/boot-city.js` (imported first by `app.js`). A link into the other city, or the
  picker in Settings, saves `settings.city` and reloads the page (`app.js:633-649`), so modules may read the city at load time.
- `?demo` in the page query (not the hash) switches to made-up live data from `js/demo.js`; `?demo=nosvc|error|stale`
  shows those states (`api.js:20-21`).

| Hash | Module | Shows | `app.js` |
|---|---|---|---|
| `#/` | `app.js` (`mountHome`) + `home-view.js` | the search in the sheet; Places and recents at mid, favourites with their next arrival at up (section 12) | 730, 508 |
| `#/stop/{code}` | `arrivals-view.js` | arrival tiles for one stop (LIVE or ΠΡΟΓΡ.) | 684 |
| `#/bus/{vehicleCode}?route=&stop=` | `bus-view.js` | one bus in three rows: the bus, my stop (the one it was opened from), the terminus; «Όλες οι στάσεις» opens the rest. The map shows only the road from the bus to my stop (`roadAhead`), the bus and the minutes, and zooms in as the bus comes closer until the user moves it | 697 |
| `#/favorites` | `app.js` (`mountFavorites`) | saved stops | 717 |
| `#/pin?lat=&lng=` | `app.js` (`mountPin`) | stops within 1.5 km of a long-pressed point | 721 |
| `#/place?id=home\|work\|new\|<id>` | `place-view.js` | set or change a saved place in the sheet (TEL-239) | — |
| `#/settings` | `settings-view.js` | settings, data, about, credits | 709 |
| `#/report` | `report-view.js` | problem report form | 713 |
| `#/install` | `install-view.js` | how to install the app (TEL-409; ☰ row only in a browser tab) | — |
| `#/times`, `#/times/{line}`, `?day=weekday\|saturday\|sunday` | `times-view.js`, `line-times.js` | the operator's whole timetable: every line, or one line's day hour by hour (TEL-450; ☰ → «Δρομολόγια», only in a city with `timetable.json`). Either number of a pair opens the same line (601 / 609) | — |
| `#/privacy` | `privacy-view.js` | what happens to the user's data, then the terms of use (TEL-468; ☰ and Settings → Σχετικά). A change to CLAUDE.md rule 4 or 6 changes its text and `VALID_FROM` | — |

An unknown first segment goes back to `#/` (`app.js:660`). `SNAP` (`app.js:630`) says how high the sheet opens for each view.
Every view exports `mountX(container, ctx, params) → { destroy() }`. It draws inside `container` and must remove its timers,
pollers, listeners and map markers in `destroy()`. `ctx` (`app.js:812-816`) holds `data`, `map`, `location`, `navigate(hash)`,
`sheet.snap(to)` (`'peek' | 'half' | 'full'`), `toast(text, opts)` and `switchCity(id)`. `sheet.js` is a bottom sheet on phones
and a left panel from 900 px.

## 3. Module map (`web/js/`)
Marked **(W)** are also imported by the Worker, so they must not touch the DOM.

- **Shell and map**: `app.js` (boot, router, search box, menu, locate button), `sheet.js` (the sheet), `map.js` (MapLibre
  wrapper, markers, follow mode), `ui.js` (`h()` DOM helper, icons, toast, line badge), `motion.js` (spring engine), `home-view.js` (the home's Places row and
  live favourites), `glass.js` (the glass effects; loaded by `index.html`, nothing imports it), `color.js`
  (makes line colours readable), `index.html` and `app.css` outside `js/`.
- **Live data**: `arrivals.js` **(W)** (live vs scheduled, ETA text), `api.js` (`fetchLive`, poller, stats), `arrivals-view.js`
  (stop view and the tile), `demo.js` (`?demo` data).
- **Location**: `location.js` (the one GPS service), `geo.js` (distances, bearing, `inArea`), `walk.js` (walking time,
  OSRM), `city-detect.js` (offers the other city when GPS is inside its box).
- **Search and places**: `geocode.js` (stops first, then Photon), `places.js` (saved home/work places, see section 5).
  Our own streets (`ownPlaces`, `streets.js`) show at once while typing, also offline; Photon's places join them later
  (`joinPlaces`). `fuzzy.js` does the matching: same-sounding letters are equal, Latin letters work, and a word of 5+
  letters may have one mistake, of 9+ two. For stops a wrong letter
  counts only when nothing else matches, but «και» = «&», an abbreviation in the stop's name (`stopWords`: «Πανεπ.») and
  another ending («Πανεπιστήμιο» / «Πανεπιστημίου») always match, after the names written as typed (`rankStops` in `data.js`). A street with a number
  we are sure of asks Photon nothing.
  When Photon finds nothing for Latin letters, `geocode.js` asks once more in Greek letters. With a house number it asks
  for the street first (usually cached: it was typed just before) and `addresses.js` (TEL-497) finds the number's spot on
  it from `addresses.json`. A sure spot (`isSure`: its neighbours confirm it, about 9 in 10 within 50 m) is shown as is,
  with no more requests. Otherwise Photon is asked for the exact house; without one the result is our spot, or the middle
  of the street, both `approx: true` («κατά προσέγγιση»). The area under a number is that of the nearest part of the
  street. When Photon does not answer, the typed street name is looked up in `addresses.json` directly; if that finds nothing, the list says the search failed, not «Κανένα αποτέλεσμα».
  OpenStreetMap bus stops from Photon are dropped (our stops cover them). A Photon place whose name starts with
  the query gets `exact: true` and goes first; then the search list shows «Τόποι» above «Στάσεις», unless a
  stop's name starts with the query or its code is the query (TEL-161).
- **A chosen time** (TEL-174): `when.js` (the panel, opened by `trip-view.js`) and `timetable.js` (pure: which service runs
  on a day, and `planAt()`). `trip-search.js` (pure) looks at every stop within 800 m of both ends and at every bus around
  the time, forwards or backwards, and `buildDirect()` / `buildTransfer()` of `trip.js` make its trips itineraries. No live request is made.
  «Τώρα» (TEL-511): `app.js` hands `planTrips()` the file (`timetable`) and the tools that read it (`paper`), because those import
  `trip.js`. The buses of the day are searched first, up to 5 stops are asked where the best trips are boarded, and
  `withPaper()` corrects or removes buses by the answers. On the first plan the timetable's trips are shown before the
  stops answer, and a round of questions waits 4 s at most. No bus within 90′: reason `no-bus-now` and `nextBus`.
- **A stop with no arrivals** (TEL-513): `next-bus.js` (loaded by `arrivals-view.js` only then) shows the next buses of the timetable
  (`nextAtStop()` in `timetable.js`), up to 3 lines of the first day that has any. Never LIVE; «περίπου» away from the terminus.
  «Για σήμερα τέλος» only when citybus.gr has just answered with nothing and we have the times of every line of the stop. Patras only.
- **The whole timetable** (TEL-450): `times-view.js` draws it, `line-times.js` (pure) says which routes and which return number
  make up a line (`GROUPS`, by hand) and which date each day tab shows. A new route in `timetable.json` needs a place in `GROUPS`
  (`tests/line-times.test.mjs` fails without it).
- **The last bus back** (TEL-512): `trip-back.js` (pure) searches the timetable from the destination to the start and `app.js` puts the
  answer on each itinerary (`it.back`). **Off for users** (`BACK_CHECKED = false`) until the winter timetable is read again after the
  holidays; on in the dev version and with `?dev`. It is said only when the last bus leaves within 4 hours of the arrival, or before
  it. Never for a walk, a place within 1 km, the saved home, a trip turned round, or when a line with gaps in the timetable (`GAPS`)
  or an uncertain stop order could still take you back later. The time is always early: our estimate less 15% of the ride
  (3′ at least), down to 5′; the printed time at a first stop. A return with a change counts only with 10′ or more between the buses.
- **Step by step**: `guide.js` (opened by `trip-view.js`; compares the position with the stops on the device, polls the stop
  where you wait, then the one where you get off and, with a change ahead, the next bus's: two at most).
  When the trip goes wrong (TEL-514) `trip-rescue.js` (pure) judges it from those answers: `follow()` / `stateOf()` one bus,
  `changeNow()` / `judge()` the change, `planOnBoard()` other routes from inside the bus, `offers()` the one or two rows shown.
  It says a bus has passed only after two answers without it, and marks what it is not sure of («Μάλλον», «ΠΡΟΓΡ.»).
  `makeTripRescue()` in `app.js` hands it the network: asked once per trouble or on a tap, never on every position.
  The trip never changes without a tap.
- **Vehicle**: `bus-view.js`, `data.js` (loads stops, lines, routes; search ranking).
- **Storage, settings, share**: `store.js` (the main blob), `settings-view.js`, `share.js` (Web Share, else clipboard),
  `usage.js` (anonymous counts), `stats-ask.js` (asks once before them, TEL-501), `app-update.js` («update the app» when older than the worker's `minApp`, TEL-286).
- **First run, welcome, report**: `setup.js`, `welcome.js`, `report-view.js`, `report.js` **(W)** (validation and diagnostics
  whitelist), `platform.js` (iOS/Android, installed or browser).
- **Language and text**: `i18n.js` (`t`, `tn`, `N_`, `lang`), `i18n-en.js` + `i18n-en-report|welcome|setup|home.js`, `text.js`
  (`titleCase`, `searchKey`), `accents.js` (word list).
- **City and routing**: `cities.js` **(W)** (city table), `route.js`, `boot-city.js`.

## 4. Data files
- Patras lives in `web/data/`, other cities in `web/data/{city}/` (`dataDir()` in `cities.js:44`): `stops.json`, `lines.json`,
  `routes.json`, `shapes.json`. They are committed and refreshed with `npm run fetch-static` (stops and lines, then routes;
  see UPSTREAM-API.md) or `npm run build-routes` (routes and shapes only). For another city add the flag:
  `npm run fetch-static -- --city=corfu`, `npm run build-routes -- --city=corfu`.
- `routes.json` has `version`, `generatedAt` and `routes`. Each route has `code`, `lineCode`, `direction`, `stops` (ordered
  codes), `legSec` (seconds per leg) and `confidence` (0 to 1). **The stop order is inferred**, not official. In Patras 10 of 80 routes
  have `confidence < 0.5`; in Corfu 0 of 55 (counted in the files). `data.js:15-30` drops unknown stops and rebuilds a bad `legSec`.
  A stop the OSRM trip puts in the wrong place is moved back when the road agrees (`repairOrder`, TEL-439); the
  routes that still have one are listed in `tests/route-detour.test.mjs`.
  A stop OSRM snaps to the wrong one of two roads gets the right road's direction in `scripts/snap-hints.json` (OSRM
  `bearings`, route calls only), with the reason next to it.
- `streets.json` (TEL-497): every street name with its middle (`[name, lat, lng]`), OpenStreetMap's roads through Overture
  Maps. Built by `npm run build-streets`, committed, loaded when the search opens (about 31 KB for Patras). Corfu's is built
  by `npm run build-search -- --city=corfu`, together with its `addresses.json`: it matches each shop's address to the street
  of the map with such a name next to the shop, so a street may have a 4th item, its other names, and 14 streets the map
  does not name come from the shops.
- `houses/14/{x}/{y}.pbf` (TEL-497): the houses OpenStreetMap lacks (Microsoft's footprints through Overture Maps, ODbL),
  as small vector tiles, so the phone loads only what is on screen (at most 52 KB a tile). Built by `npm run build-houses`
  (`-- --city=corfu`), committed, drawn by `addHouses()` in `map-style.js` like the map's own buildings. A tile with no such
  houses has no file: its 404 is expected. Not in SHELL.
- `places/14/{x}/{y}.pbf` (TEL-497): cafés, food, shops, chemists and hotels the map lacks outside the centre (345 in Patras,
  234 in Corfu on 2026-12-24), from Overture Maps, as small vector tiles like the houses. Built by `npm run build-places`
  (`-- --city=corfu`; `--list` prints them for a check by eye), committed, drawn by `addPlaces()` under every label
  of the map, so they never push out a street name or a place it has itself. Not in SHELL.
- `places.json` (TEL-497): the same places as `[name, class, lat, lng]`, written by the same script, so what the map shows can
  be searched (`extra-places.js`; about 9 KB for Patras over the network). Loaded when the search opens; they come after
  Photon's answers and send nothing to anyone.
- `landmarks.json` (TEL-524): the city's known places (universities, hospitals, ports, stations, squares, churches, schools,
  neighbourhoods; 551 in Patras, 434 in Corfu on 2027-01-02), OpenStreetMap's as the map's own tiles have them:
  `[name, OSM tag, lat, lng, English name, other names]`. The other names are written by hand in `scripts/landmark-names.json`
  («Πανεπιστήμιο Πατρών», which OpenStreetMap calls «Πανεπιστημιούπολη Πατρών»), best known place first: the search breaks
  ties by that order. Well-known places the tiles lack (the bridge, Veso Mare) are whole rows under `extra` there. Built by `npm run build-landmarks` (`-- --city=corfu`), committed, loaded when the search opens (about
  14 KB over the network). `landmarks.js` finds them while typing, offline and with a wrong letter; nothing is sent to anyone.
- `addresses.json` (TEL-497): known house numbers per street (`number, lat × 1e5, lng × 1e5, …`), from the addresses of
  shops in Overture Maps. Built by `npm run build-addresses` (Corfu: `build-search`, above), committed, loaded only when someone
  searches a street with a number. On 2026-12-22, with a fifth of the shops held out: Patras half within 15 m, 81% within
  100 m, no answer for about 3 in 10. Corfu on 2026-12-31, the same way, asking as the shops write it: a spot for the number in
  about 7 of 10 (before `build-search` 4 of 10), nothing at all in 1 of 10 (before 3); of the sure spots 3 in 4 within 50 m. It holds no shop name or phone.
- `timetable.json` (Patras only, `loadTimetable()`): departures from the first stop of each route, per kind of day. Built by
  `node scripts/build-timetable.mjs` from `scripts/timetables/patras.json`, which was read by hand from the operator's pages
  on 2026-12-24. **By hand, too:** the end of the holiday service (assumed 7/1/2027), the public holidays without a notice
  (assumed Sundays) and `validTo` (15/6/2027; after it the «Τώρα» button disappears). The normal weekday times were
  hidden in the pages on that day: check them again after the holidays. Trips whose variant has no route in the app are left
  out (`-v` lists them).
- `shapes.json` (drawn line geometry) is loaded on demand by `loadShapes()`; a city without it just has no drawn lines.
- `web/fixtures/live-1011.json` is one real upstream answer, used by `?demo` as a fallback.
- Codes are strings and keep leading zeros (Corfu route `093` is not `93`). Never turn a code into a number. Stop codes repeat
  between cities, so every cache key and stored item carries the city.

## 5. Storage on the device
| Key (`localStorage`) | Holds | Where |
|---|---|---|
| `patra-bus:v2` | One JSON blob, schema 3: favourites, recents (stops and places), settings, first-run flags | `store.js:8,10` |
| `patra-bus:places` | Saved home, work and up to 3 custom places, with coordinates the user chose | `places.js:8` |
| `patra-bus:loc-granted` | `'1'` once a GPS fix worked, so the app may start location without a prompt | `location.js:14,126` |

| Key (`sessionStorage`) | Holds | Where |
|---|---|---|
| `patra-bus:boot` | `'1'` once this tab or app process has started: the boot screen shows only before it is set | inline head script of `index.html` |

Every access is wrapped so a blocked or full storage falls back to memory (a blocked `sessionStorage` shows the boot screen).
The old `favs` key is migrated and removed (`store.js:128-132`). The inline head script of `index.html` reads the theme
and the language from the blob before first paint.

Favourites, recents and places each carry a `city`; an item without one is Patras. Lists show only the active city.

Flags inside the blob's `settings` (`store.js:19-32`):
| Setting | Meaning | Set when |
|---|---|---|
| `city`, `lang`, `theme` | preferences | user changes them (`bufferMin` dropped in TEL-446) |
| `setupDone` | first-run setup was shown | when it opens (`setup.js:50`) |
| `welcomeSeen` | testers' welcome was shown | when it opens (`welcome.js:21`) |
| `usageStats` | absent = not answered, nothing is counted; `true` = yes; `false` = no (TEL-501) | the card on home (`stats-ask.js`), Settings → Data |
| `usageDay` | Athens day of the last `open` count sent | after a successful POST (`usage.js:46-47`) |
| `usageInstall` | the `install` count was sent | after a successful POST (`usage.js:51-52`) |

"Διαγραφή όλων των δεδομένων" (`settings-view.js:222`) calls `clearAll()` (removes the whole blob, flags included;
only `usageStats: false` is written back, so the counts stay off), `clearPlaces()` (the places of every city) and
`location.forgetGrant()` (removes `patra-bus:loc-granted`) (TEL-498). `resetSettings()` in `store.js:220` keeps `city`, the flags and
the usage keys (`KEEP_ON_RESET`, line 35), but no screen calls it today.

## 6. Live polling
- `fetchLive(code)` (`api.js:166`) remembers the last attempt per `city/stop` for 15 s (`MIN_GAP_MS`, success or failure) and
  shares one request between callers, so no screen can ask the Worker more often than that.
- `createLivePoller` (`api.js:189`) asks every 20 s (`POLL_MS`) and only while the page is visible (`visible()` line 201,
  `onVisibility` line 240); it stops on `visibilitychange` and resumes with a fetch if the last attempt is older than 15 s.
- Back online (TEL-68): on the browser's `online` event every poller fetches at once. An attempt that failed while the phone
  had no network never reached the Worker, so it does not count for the 15 s; any other attempt does, and the fetch waits
  for the 15 s. If that first fetch fails (phones often say «online» too early), one more follows 15 s later.
- Data older than 60 s is "stale" (`STALE_MS`). `fetchStats` asks the Worker for typical delays, remembered 10 min per route and stop.
- `API_BASE` (`api.js:24-26`) is `http://localhost:8787` on `localhost`/`127.0.0.1`, otherwise the deployed Worker at its custom domain `https://api.projectcodehq.com` (TEL-435, v0.9.5).
- `?debug` puts `window.__app` (`map`, `sheet`, `ctx`, `data`) on the page (`app.js:818`).

## 7. Location
The position stays on the device (CLAUDE.md rule 6). `location.js` does not use the network. `autoStart` (TEL-482) starts
location on open when it is granted, or when the flag `patra-bus:loc-granted` says it was allowed before (iPhone forgets
the grant and reports `prompt`, so it may show its own prompt); a denial removes the flag. On a cold start the code of the nearest
favourite within 2 km (TEL-481), else of the nearest stop (never the coordinates) can reach our worker through the stop card it opens (`start-stop.js`, TEL-365). Two
requests with a position leave the phone:
- **OSRM** (`walk.js:70`): start and end of a walk with 5 decimals (about 1 m), at most one request per second (`gapMs`, line 34),
  timeout 6 s, a minute of straight-line estimates after three failures or a 429. Without an answer `walkEstimate`
  (line 17) gives a straight-line time times 1.3. Callers: the trip planner's walking legs (`app.js` `makeTripPlan`).
  The request carries `referrerPolicy: 'origin'` (`OSRM_REFERRER_POLICY`): the server sees the site's address as the Referer, never a path or
  query (TEL-459); on `localhost` it is `'no-referrer'`. A script cannot set `User-Agent`; the contact email is in Settings → Σχετικά → Πηγές.
  The stop's "Οδηγίες ως εδώ" pill and the hold menu's item open `#/trip?stop=<code>` (TEL-322).
- **Photon** (`fetchFeatures` in `geocode.js`): a bias `lat`/`lon` rounded to 2 decimals (about 1 km), plus the typed text, the city box
  and `lang` (`default` = the local Greek names, `en` in the English app unless the query has Greek letters; TEL-309, TEL-303).
  The search starts 350 ms after typing and needs 3 characters (`app.js:436-453`). Without GPS the map centre is used.

## 8. Names and accents
Upstream names are uppercase without accents. `titleCase()` (`text.js:33`) makes Title Case for display, with a final ς.
Accents come only from `accents.js` (402 entries, each word with a single correct accent in a place name). Ambiguous or unknown
words stay unaccented; nothing is guessed. `searchKey()` (`text.js:42`) ignores accents, case and ς/σ, so search works either way.
Stops have their own key, `stopKey()`: it also drops punctuation and «και» / «&», and joins initials (Τ.Ε.Ι. = ΤΕΙ).
The dictionary does not look at the city, so a Corfu word that is in it is accented too (for example ΑΓΙΑ).

## 9. Service worker (`sw.js`)
- It pre-caches `SHELL` (must all exist) and `OPTIONAL` files (a 404 is fine) and serves same-origin GETs network-first with a
  4 s wait, then the cached copy (`sw.js:137-163`).
- It never touches `/api/` or other origins (`sw.js:220`). The one exception is `tiles.openfreemap.org` (styles, TileJSON, tiles,
  fonts, sprites) in the cache `patra-bus-map-v1`, at most 4000 entries, oldest tiles trimmed first (`sw.js:5-6,165-209`).
  OSRM and Photon are never cached.
- `CACHE` (`sw.js:4`) is rewritten at deploy by `scripts/stamp-cache.mjs`; nobody bumps it by hand. The committed value stays.
- There is no offline map download any more; only the runtime map cache above exists.
- `app.js:836-839` registers it after load. A page offline shows a pill over the map (`#offline-pill`), unless
  the sheet says it itself (`[data-offline-said]`: the stop's banner or error, the bus's banner) and is at mid or up (TEL-69).

## 10. Boot screen, first run, welcome, problem report
- **Boot screen** (TEL-255, variant C «Σήμα LIVE»; `index.html` `#boot` and its inline head script, `css/boot.css`,
  `boot.js`): about 1.7 s on a cold start that lands on home. The app icon opens, its road spreads over the screen, the
  stop inside it grows into the logo with «Telematica» and BETA, and the logo lands on the stop that opens (TEL-365).
  **Which stop** (`start-stop.js`, on the device): the nearest within 800 m if location is already allowed and a fix comes
  within 1 s of the first frame, else the first favourite, else the last stop opened, else home. A stop opened this way
  is not saved as a recent (CLAUDE.md rule 6). iPhone launch pictures: `icons/startup/`, not in SHELL. Each moving part is its own HTML
  layer animated with `transform`/`opacity` only, so the compositor runs it while the app loads. Never
  on a deep link, not again in the same tab or app process (`sessionStorage` `patra-bus:boot`), so not after the reload of
  a city change or on return from the background. The head script decides before first paint, sets `<html lang>` (same
  rule as `resolveLang`) and owns the state (`window.__boot`), so a tap skips it before any module loads. `app.js` calls
  `bootScreen.finish()` after the first `route()` and on both error paths; the landing starts at the later of that and 1190 ms
  (500 ms with reduced motion). Still loading then: a pulsing green ring. With no stop or no map at all, the logo fades at the centre. A CSS failsafe hides it at 5 s. The setup
  opens on `bootScreen.leaving`, the welcome after the setup and the boot screen. `?boot` forces it on any hash,
  `?boot=hold` keeps the last frame until a tap. The artwork is `icon.svg`'s: a rebranding changes both.
  Until the first view mounts, `#sheet-content` holds three text-free skeleton rows with `aria-busy="true"` (issue #32).
- **Setup** (`setup.js`, `css/setup.css`): three steps on the first start that lands on the home view (language, city, what LIVE
  and ΠΡΟΓΡ. mean). `app.js` opens it before the first `route()`; the dialog appears once the boot screen starts to leave. `setupDone` is set when it opens, so a reload does not
  bring it back. The language applies at once, the city on close (a new city reloads). «Παράλειψη» (the ✕ circle) or Esc
  closes it. On a phone that is not in Greek it first switches to the phone's language (`initialLang`, D1 of TEL-247), so
  that language is stored even if the setup is skipped. Look (TEL-247): the stop card's glass card and kit header (back ·
  progress · skip), same height on every step (only the step scrolls). `?setup` previews without the flag or the D1 switch.
- **Welcome** (`welcome.js`, `css/welcome.css`): a one-time thank-you for the first testers, only when the app runs installed
  (`platform.js` `mode === 'app'`), after the setup closes and the boot screen has left (`app.js`, `boot()`). `welcomeSeen` is set when it opens, not when it
  closes. Its emblem is the logo (`icon.svg`). It links to `#/report`. `?welcome` previews it without the flag. Motion: a spring for the card, keyframes for the
  decorations; with reduced motion a fade of at most 180 ms.
- **Problem report** (`report-view.js`, `report.js`): opened from the menu or from a stop's last row (it then names the stop, and ✕, a pull down and the end all go back to it); category, text (10 to 2000 characters), optional email, a hidden honeypot field and
  the diagnostics shown before sending. Sent as `POST /api/report` with only the typed text plus `diag`. `diag` is a whitelist
  (`report.js:106-121`): app version, city, language, screen name and public stop/line code, os, browser, install mode, viewport
  size, online, theme, service worker on, demo. Never the URL query, coordinates, user agent or IP. The Worker checks it again
  (WORKER.md). In `?demo` nothing is sent.
- **Usage counts** (`usage.js`): `POST /api/count` with `{metric, city}` for `open` (once per Athens day) and `install` (once).
  Sent only with `usageStats` `true` (the user said «Ναι», TEL-501). Not sent with Global Privacy Control, `?demo`, or off `https://costgal.github.io`. The rule is CLAUDE.md rule 4.
- **Version check** (`app-update.js`, TEL-286): once after boot, `GET /version` with no body and no credentials. When
  `APP_VERSION` is older than `minApp`, a toast «Η εφαρμογή χρειάζεται ενημέρωση.» with «Ενημέρωση» (fetch the new service
  worker, then reload). Not in `?demo`; silent on any failure.

## 11. Credits
CLAUDE.md rule 5 says these stay visible.
- **Settings → Σχετικά → Πηγές και άδειες** (`settings-view.js:11-19,245-248`): © OpenStreetMap contributors, OpenFreeMap,
  MapLibre GL JS, OSRM / FOSSGIS routing, Photon by komoot, Overture Maps Foundation, and the active city's citybus.gr site.
- **Map**: MapLibre's attribution control, always open as one line of text just above the sheet (`#map-attrib`; `map.js`
  `AttributionControl({ compact: false })`, moved there by `attribInto`). No (i) button; its text comes
  from the map style (OpenFreeMap and OpenStreetMap).

## 12. Glass UI, UI kit, sheet and home (TEL-83, on `main` since 2026-11-24)
The `app.js` line numbers elsewhere in this file are from before the glass merge and may be off (finding of TEL-83). The
look and its rules: `docs/DESIGN.md` §4 and §10, `docs/UI-PROTOCOL.md`.

**Home (TEL-232, Apple Maps search mode)** = map + the search in the sheet. Low: the search alone. Mid: Places
(`mountPlacesRow`: Σπίτι, Δουλειά, up to 3 own places, "+") and the recents (mid ends 20% into the 2nd). Up: favourites with
their next arrival live (`mountFavoritesLive`, polls only while the sheet is up). `js/home-view.js` + `css/home.css`;
`mountHome` in `app.js` lays them out. A set place opens the trip to it from where you are (`#/trip?…&from=home`, TEL-505), an empty one and "+" open
`#/place?id=…` (`place-view.js`, TEL-239); touch & hold on a set place opens «Στάσεις κοντά / Αλλαγή / Διαγραφή». Your own places also store an icon id from the library in `place-icons.js`. The old «near you» card (`nearby.js`) was removed in TEL-447.

**UI kit (TEL-268): `web/css/ui-kit.css`.** The shared pieces of the locked stop card style (`docs/DESIGN.md` §10,
rules in `docs/UI-PROTOCOL.md`): `.g-circle`, `.g-pill`, `.card-head` + `.card-title`, `.sheet-inset`, each with its plain
and its `html.glass` rules. It loads right after `glass.css` (so it wins over module CSS of the same weight); a view adds
the class next to its own (`stopv-top card-head`) and keeps only what is its own in its CSS.

**Glass (TEL-83): `web/css/glass.css` + `web/js/glass.js`.** The CSS loads always and is active only under
`html.glass`, which `index.html` sets in its markup (glass is on for everyone since 2026-10-29); `index.html` also loads
`js/glass.js` as a module (app.js never imports it).
All rules use `--g-*` variables; inside `.sheet` it overrides `--card` with a translucent tint, so every card-coloured
surface there turns tinted without touching module CSS. The fallbacks only reset the `--g-*` variables.
`glass.js` (no exports): on Chromium (`navigator.userAgentData`) appends two SVG displacement filters (`#g-lens`,
`#g-lens-lg`, map drawn on a canvas) and sets `html.glass-lens`; on pointerdown puts `.g-press` on the
control under the finger (`button, a[href], [role=button], summary, label, .atile-link`; its round `.sb-btn` buttons on
their own; else the glass surface), grows it with a Web Animation on the `scale` property (so module transforms are
untouched; ~16 px for round buttons, ~10 px for the rest; never the sheet, menu, dialogs, sheet handle or full-width list
rows, which get a CSS highlight instead), leans it via `translate` while held, and springs it back on pointerup/cancel.
No finger light (removed in review 2). Round buttons get `z-index` while pressed and `.sheet-content` gets
`--g-headroom` (12 px) of padding-top, which `sheet.js` also adds to the peek height, so the scroller never cuts them.
The locate button gets `.g-ping` on click (a ring). **Sheet (TEL-222):** `sheet.js` has three states, as in Apple
Maps: `peek` = low (handle + the view's first row: the first `.stopv-head, .ex-head, .view-head` in the content,
or home's `.sheet-search`; a view can end low further down with `[data-peek-end]`, as the stop's line under its name does, TEL-224/227;
unless `setPeek()` gives a height; a ResizeObserver on the content keeps low and mid in step as rows appear, except while
held or up), `half` = mid (default: half the screen, or where the view marks `[data-mid-end="<share>"]`: the stop a third into its second
arrival, home under its card; kept to 35–60% of the screen, TEL-224), `full` = up. It writes `--sheet-t` (0 at peek, 1 at half, 2 at
full) every frame; `glass.css` draws the sheet from it on `.sheet::before` (the sheet box stays full width and clear): a
floating rounded card with a margin at peek/half (tint from `--g-sheet-a0` to `--g-sheet-a1`), edge to edge, to the
bottom and solid at full (`--g-up`, cards `--g-up-card`); `.sheet-body` is clipped to the card. A release lands on the
nearest state with half pulling harder (`HALF_PULL`, 0.85), and a flick moves one state, two (up <-> low) when it is fast
(`FAST_FLICK`, ≥ 1200 px/s) or the finger itself passed the middle one. **Search (TEL-223):** `#menu-btn` (`.menu-fab`) is a fixed round button at the top left, outside the sheet; `#searchbar`
(`.sheet-search`, sticky) and `#search-panel` are the first children of `#sheet-body`. `app.js` shows the search on home
only (`route()`); opening it adds `.searching` to `#app` (CSS hides `#sheet-content` and `#map-note`) and snaps the sheet
to `full`; a close by the user (the ✕ `#search-close` next to the field, Escape, tap outside; ☰ also ends it before opening
the menu) snaps it back to the state it had. On phones, home's sheet reaches `--safe-top` at full and the ☰ slides
down into the search row (its `top` follows `--sheet-t`, which `sheet.js` also writes on `<html>`). An empty field lists
recent searches, then up to 4 stops within 800 m of the device's last fix (`nearestStops`, on the device only). A touch tap on the field while the sheet
is not up focuses a hidden `.kb-proxy` input at the top first (the keyboard must open inside the tap), and hands the focus
to the field 320 ms later, once the sheet is up: focusing it low would make iOS pan the page above the keyboard. A
`visualViewport` listener writes `--kb` (keyboard height) for the results' bottom padding; it never scrolls the page (with the
keyboard open, a programmatic scroll shifts iOS's hit-testing of fixed elements and taps miss). `.menu-fab` has its own
layer (`translateZ(0)`), or iOS hands taps on it to the sheet's scroller underneath at full. The map's top padding
is measured from the ☰ (the saved-place chips that shared its row are gone since TEL-232: the places are in the sheet). The map does not follow the sheet: `map.setPadding()` only stores the padding for the next
fit or fly. Only when a snap goes between peek and half (not a drag, not to or from full, not a snap from `route()`)
`app.js` calls `map.recenter(focusPt)`: the stop or pin of the view, or on home the user's location if the map has it
(Apple Maps). One spring per move
(`SPRINGS` in `sheet.js`: a hint of bounce peek→half, more half→peek, none to/from full). It dispatches `sheet:settle` when it comes to rest (`glass.js` re-places the chip lens then, except at low),
`sheet:leave-full` when it starts down from up (the stop puts its two-line name back to one line, TEL-227; then `snap()`
measures low and mid, which are not measured while up) and `sheet:stop`
while a drag passes a state, which `glass.js` turns into a tick on the handle's pill. It listens for `sheet:hold` (bubbling from a view, sent just before a change): it fits what is there now, then stays where it is until the next drag or `snap()` measures again, so content that changes on screen pushes down instead of moving the sheet (TEL-348). The stop sends it for every change after its first fitted render (a line filter, the 20 s poll, a late «συνήθως» mark); the trip for a tap or arrow key on its options. The lens's bounce is the ☰ theme row's in every row: about 5 px per chip passed, at most ~10 (`BOUNCE_PER_CHIP`, `MAX_BOUNCE` in `glass.js`). The handle is 18 px with a 30 px
touch strip (`::after`); its pill is the iOS grabber, 36 × 5 px, 8 px from the top. Toggles `.g-scrolled` on the sheet when `#sheet-body` has scrolled (the
sticky headers' `::before` blur layer shows then). Menu morph: a MutationObserver on `#menu-pop`'s style follows the
opacity app.js's popover spring paints (= progress) and sets `clip-path: inset(… round …)`, `translate` and `--g-morph`
in two phases (a circle swelling around the ☰
button's centre, then opening into the panel's box; also `--g-morph` on the button, which blurs its lines out) (disconnects while writing; adds `html.glass-morph`, which keeps the shell
opaque and fades the items by `--g-morph`); not with reduced motion. Adds a ✕ (`icon('close')` from `ui.js`, class `.g-x`) to
`#menu-btn` and puts it back whenever app.js redraws the button (☰ ↔ back); CSS crossfades ☰ → ✕ by `--g-morph`.
Sets `html.glass-fx`. Other morphs, with their own timing (Web Animations on `clip-path`/`translate`/`opacity`): one
MutationObserver on `hidden`/`class` catches the stop's `.stopv-menu` and MapLibre's `maplibregl-compact-show`; on
open it plays circle → panel, on close it puts the popover back on screen, plays it back into its button and hides it
at the end (a WeakSet marks its own changes). ⋯ gets a stacked ˄ (`.g-morph-btn`, `.g-open`). Chips: a `.g-lens` in
`.stopv-chipbar` (outside the row the view rebuilds) placed on `.stopv-chip.on` after every rebuild, animated from the
chip that was selected at pointerdown, and kept in place on horizontal scroll. Does nothing with reduced transparency or more contrast; with
reduced motion nothing grows, moves or ticks (no `scale`/`translate`/ping). Tests: `tests/e2e/glass.spec.mjs`. Screenshots:
`npm run shots -- --map`. Rules in DESIGN.md §4.
