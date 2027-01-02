# Decisions

Product decisions by Kostas that a session cannot read from the code. Newest first. Each entry: the date, what was
decided, and what it means for the work. A decision changes only with a new entry here; the Notion card is the history.
The list of features (keep / cut / later) is the Notion card TEL-216.

## 2027-01-02: Fanis sees the statistics too (changes TEL-416 and TEL-466)

- Kostas: Fanis sees the usage numbers like Kostas and Amarildo do, on `/stats` and in the private Slack channel. CLAUDE.md
  rule 4 says so now.
- Nothing else changes: nobody outside the three sees them, Claude never holds `STATS_TOKEN`, and no number goes in the
  public repo, its logs or `#08-claude`.

## 2027-01-02: statistics count unique devices, for those who say «Ναι» (changes TEL-501)

Kostas. This replaces the «Statistics» line of the 1.0 scope (2026-12-22, below) on one point: the numbers are no longer
only anonymous counters.

- **A random number per device**, so visits of the same device can be linked. Only for users who press «Ναι» to the
  question, and only for internal use: never sold or given to anyone.
- **Why.** Kostas wants exact numbers to draw conclusions from: how many devices, how many come back after 1, 7 and 30
  days, where they came from (to see which promotion works), which features they use, and crashes and speed if possible.
  Separate counters cannot link these. A middle way, where the phone sends ready answers without a number, was refused.
- **Known limits.** It counts devices, not people, and only those who said «Ναι», so a total means «at least».
- **Nothing changes yet.** CLAUDE.md rule 4, the privacy text and the «Ναι / Όχι» question stay as they are, and the
  code follows them, until Kostas approves a full solution. Then the three texts change first, and the code after.
- **Before the next big release** the new question and texts are ready, so users are asked only once.
- **Still open**, part of that solution: what exactly is kept, where, for how long, and how it is deleted when someone
  changes their mind.

## 2026-12-25: smarter routes, what goes into 1.0 (TEL-515)

Kostas answered ten ideas on one page. The locked 1.0 (2026-12-22) gets an exception for these, because much of it was
built faster than planned. Nothing comes out in exchange.

- **In 1.0:**
  - The stop card is never empty: when nothing is coming, it says when the next bus is.
  - Last bus back. Take care when it is suggested, it does not always make sense, and its look gets a separate check.
    It is switched on only after the timetable is checked again after the holidays, it says the earlier time when in
    doubt, and it leaves out lines whose timetable has gaps.
  - A daily check of the operator's timetable pages, with a Slack message when they change.
  - «Βγες τώρα» is the default of the arrival reminder: the time to walk to the stop is counted in. The user's location
    stays on the device (CLAUDE.md rule 6).
- **In 1.0 only if a measurement is good:** the mark «Δεν δίνει σήμα» on a bus that should have left its terminus and
  is not live. Never «δεν έρχεται»: we cannot know that. Its look needs care. The measurement is
  `scripts/check-no-signal.mjs`, on working days with the normal timetable.
- **Yes, small:** the worker collects real delays by itself at 3 stops, in working hours only. This is the one case where
  it may call citybus.gr without a user asking for delay statistics. The screen for it comes after 1.0.
- **After 1.0:** the Corfu timetable.
- **No:** «Αν το χάσεις» (what to do if you miss it), which side of the road the stop is on, and help for the first time
  on a bus.

## 2026-12-24: the get-off alert is one notification, sent only when we are sure (TEL-488, TEL-490)

Kostas, after the preview of PR #349. This replaces the two notifications of Q5 below (2026-12-14).

- **One notification, not two.** Two are too many. Whether it comes 2 stops or 1 stop before the destination is still
  open: Amarildo and Kostas's Claude settle it. No setting.
- **Only when we are sure.** A wrong alert is a reason to uninstall. When the bus is not live or its place is in doubt
  from the start, the alert is not set and the app says why.
- **When we stop being sure, the user is told** not to wait for an alert, and nothing else is sent.
- **Known gap:** a phone with no internet and its screen off cannot be reached by Web Push, not even to say «don't
  wait». The app says so when the alert is set.
- **UI** (TEL-490): a bell inside the trip A→B, on the step that says where to get off. Not on the bus card, not on the
  stop card. Kostas chose it from three drawings.

## 2026-12-24: the worker deletes problem reports after 12 months (TEL-504)
- Reports are kept 12 months (Kostas, 2026-12-22) and the server deletes the older ones by itself (Kostas, 2026-12-24).
  The privacy text promises it, so this goes to users no later than the privacy page.

## 2026-12-22: the 1.0 scope is locked (TEL-216)
- Kostas chose, topic by topic, what goes into 1.0. This replaces parts A and B of the 2026-12-05 list below.
- **For whom:** first the daily rider in Patras. Corfu stays as it is.
- **After the lock** a new idea goes in only if something of the same size comes out. Bugs are always fixed.
- **Trip A→B:** one suggested trip (live first), on foot up to 1 km, «Λιγότερο περπάτημα», search with a house number,
  choice of time («Φύγε στις» / «Φτάσε ως»), and step-by-step guidance during the trip.
- **Notifications:** arrival reminder and «Θα κατέβω σε…» (entry below), and also a button inside the trip.
- **Stop and bus:** two arrivals in the mid position, a clear mark of which stop you are looking at, a small live badge in
  the low position, and the bus page designed again from the start.
- **Map:** the missing houses, and places.
- **Feedback:** a report button on the stop that says «Το λάβαμε» (no reply to the rider in 1.0), and an anonymous
  rating that asks by itself, once, after some days of use.
- **Base:** no lag on Android and cheap phones, lighter in iPhone Low Power Mode, arrivals refresh when the internet
  returns, privacy page, correct stops and roads, one final check on iPhone and Android.
- **Name:** a new name and logo come before 1.0.
- **Last, before the final phone check:** one full pass over the whole UI, every screen from the start (Kostas,
  2026-12-23). It begins when every other 1.0 item is in.
- **Statistics:** the anonymous counters start off, and the app asks first, with one quick question that does not annoy.
  Until that is built, CLAUDE.md rule 4 stays as it is.
- **Everything is ready by 2027-02-15** (Kostas, 2026-12-23, final): 1.0 and the mockups for the investor presentation,
  which stay their own group. Each card's date is in Notion. Everything the user sees is in by 2027-01-31.
- **After 1.0, no date:** stop and street names in Latin letters.

## 2026-12-14: the arrival reminder and the get-off alert work with the app closed, by Web Push (TEL-449)
- **Web Push, in 1.0** (Kostas, 2026-12-09). Both should work as close as possible to the real app, also with the app
  closed, so real use can be tested. This replaces the research proposal of «open screen only, no server».
- **Built from zero**, not from the old push code removed in TEL-256 (the 2026-11-11 entry below still holds for that).
- **Rules first.** CLAUDE.md rules 4 and 6 were changed before any code, with text Kostas approved (TEL-483, PR #338,
  2026-12-15): what the worker keeps, for how long, what it deletes.
- **Arrival reminder: one-off** (Q2). The worker keeps the push subscription with {city, stop, route, minutes} only until
  the notification is sent, the user cancels it, or 90 minutes pass, then deletes it. No repeating reminders.
- **Get-off alert («Θα κατέβω σε…») also with the screen off** (Q3), on the same Web Push setup. The worker keeps
  {city, destination stop, route, vehicleCode} once, the same way.
- **When** (Q5; replaced on 2026-12-24, above): 2 stops and 1 stop before the destination. Counted in stops, not minutes, and no setting.
- **It rests on `vehicleCode`.** TEL-485 (PR #342, 2026-12-15) measured that a bus keeps the same `vehicleCode` from stop
  to stop (Patras line 601). If a later check shows it does not, the get-off alert goes back to «app open only»
  (Kostas, 2026-12-14). A check in Corfu with a live bus comes before the code.
- **GPS** (Q4): only when location is already allowed and the app is open. The position is compared with the stops on
  the device and never leaves it.
- **iPhone:** Web Push works only in the installed app. When it is not installed, the app says so clearly.
- The `push` counter adds 1 per notification sent (day × city).

## 2026-12-05: the 1.0 feature list (TEL-216)
- Kostas went through the list on 2026-12-05 and 2026-12-06. The full list, in three parts (A: in the working 1.0, B: mockups only,
  for the investor presentation, Γ: after 1.0), is the Notion card TEL-216.
- The main 1.0 feature is a smart trip planner from A to B, made for bus travel (short trips: on foot).
- Cut: the «Περιθώριο στη στάση» setting (nothing read it; the trip keeps its fixed 2 minutes). It may come back later as part
  of «smart settings»: the app picks a good default, or asks a friendly question («οριακός ή άνετος;») instead of minutes.
- Cut for good: the «near you» card (replaces the 2026-11-24 entry below), routines, the offline map.
- Back in 1.0, built again from zero: the get-off alert («Θα κατέβω σε…») and the arrival reminder. Amarildo first works out how
  they should work, then the code.

## 2026-11-25: the install guide comes back, in the ☰ menu (TEL-409)
- Feedback: some users do not know how to install the app. Kostas put TEL-409 in the current block and asked for it now.
- A new build on the glass UI, not the old guide: the ☰ menu shows «Εγκατάσταση εφαρμογής» only while the app runs in a
  browser tab. It opens a full-height sheet (`#/install`) with only the steps for that phone and browser, or one
  «Εγκατάσταση» button where the browser has its own install prompt (Android Chrome, Edge, desktop).
- On home, on a phone in a browser tab, a glass card sits just above the sheet (it moves with it up to mid, then the
  sheet slides over it): «Εγκατάσταση» opens the browser's own install window where there is one (Android), else
  «Δείξε μου πώς» opens the steps. ✕ hides it for good on that device (`installHintDismissed`). Kostas asked for it
  more interactive the same day.
- iPhone limit: a web page cannot open Safari's «Προσθήκη στην οθόνη Αφετηρίας» by itself; only the steps can show it.

## 2026-11-24: the glass UI goes to `main` now; phone checks and speed come after, in B1
- The glass UI (TEL-83, PR #102) is merged into `main` on 2026-11-24, so real users see it on the one link they
  already have (`costgal.github.io/patra-bus/`). No separate preview link for it.
- It ships before its phone checks. These move to Block B1 and are done after: the iPhone look and motion
  (device-test issues #103, #127, #89 and #181–#229), «Οδηγίες ως εδώ» with real GPS, and speed on a cheap Android
  (TEL-70, TEL-218). The UI protocol exception list does not need to be empty first; it keeps shrinking on `main`.
- From now on UI PRs target `main`, not the glass branch.

## 2026-11-24: the «near you» card stays, but not in this version
- The «near you» card (`web/js/nearby.js`: the next bus at the stops around you, live) is kept, but it does not come
  back on the glass home in this version and does not go into `main` now. Where and how it shows is discussed in the
  feature list (TEL-216, #24).
- Until then the code and its tests stay as they are, not mounted. On the glass home, the empty search shows
  «Κοντινές στάσεις» (up to 4 stops within 800 m, without live times).

## 2026-11-21: the lines list and the line page are removed until they are planned
- The lines list (☰ → «Γραμμές», `#/lines`) and the line page (`#/line/{code}`) are removed (card TEL-248). They are hard
  to add and manage well, so they need a proper plan first. In the feature list (TEL-216) #5 is now «Αργότερα».
- What changed for the user: no «Γραμμές» in the menu or in the installed app's shortcuts; on a stop, a scheduled bus
  («ΠΡΟΓΡ.») is no longer a link (a live bus still opens the vehicle page); an old link to a line opens the home.
- They come back only with their own plan and card, as a new build on the glass UI (`docs/UI-PROTOCOL.md`), not as a
  revert of TEL-248.

## 2026-11-12: the trip planner's spare time before the bus is a fixed 2 minutes
- In the new trip planner the spare time before the bus is a fixed 2 minutes and is not read from Settings (card
  TEL-290, `LIMITS.bufferSec` in `web/js/trip.js`). The spare-time setting is a feature to rework later, in the B1 Block.

## 2026-11-11: Telematica is a navigation app for the bus; the trip planner is a beta feature
- **Direction.** The app should feel like a navigation app, as Google Maps and Apple Maps do, but focused on travelling
  by bus instead of travelling in general: you say where you are going and it takes you there by bus.
- **Trip planning from A to B by bus is in the beta.** The planner was removed in TEL-217 through a miscommunication,
  not because it is unwanted. It comes back as a new build on the glass UI (`docs/DESIGN.md` §4 and §10,
  `docs/UI-PROTOCOL.md`), with its own card, plan and PR, in its own session. It is not a revert of TEL-217.
- **Until then** the stop's "Οδηγίες ως εδώ" pill showed only the walk from where you are to that stop (glass branch,
  PR #102). Kostas found that too little; since TEL-322 (Kostas, 2026-12-05, 1.0 list in TEL-216) it opens the trip
  planner to that stop.
- **The other cuts were a clean slate.** Routines, push reminders, the get-off alert ("Θα κατέβω σε…"), the offline map
  download, the old guide and the install hint were cut on purpose, more widely than what will stay cut in the end.
  Some may return. None returns without its own entry here and its own card: "it existed before" is not a reason to
  rebuild it, and "it was cut" is not a reason to refuse it.
- **Push and routines are gone from the worker too** (TEL-256, 2026-11-30). The stored data was deleted for good. If push
  ever returns, it is built again from zero, not from the old code (Kostas, 2026-11-25).
