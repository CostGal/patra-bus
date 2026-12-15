# UI protocol (v0.5, TEL-245)

Every change a user can see follows this file. It turns the locked stop card style (`docs/DESIGN.md` §10, TEL-227) into
numbered rules, so the same look and motion hold on every card, header and sheet. `docs/DESIGN.md` keeps the reasons
and the exact values (§4 "Stop header", §4 "Glass target"); this file says what MUST be true.

- **v0.x** while block B0.5 brings the views to it, one PR at a time. **v1** when every view we keep passes it with no
  exceptions.
- **Check** says how a rule is checked: **auto** = a test checks it in CI (TEL-269), **eye** = screenshots and Kostas on
  his iPhone. The tests: `tests/ui-protocol.test.mjs` reads the files (U3, U8, U12, U14, U15, U19) and
  `tests/e2e/ui-protocol.spec.mjs` measures every view at low / mid / up (U2, U3, U4, U5, U9, U11, U12, U20). What
  breaks today is in `tests/ui-protocol-exceptions.mjs`, with the reason; a test fails on a break that is not listed and
  on a listed one that holds now, so the list only gets shorter. A PR that fixes a break removes its line.
- The kit (`web/css/ui-kit.css`, TEL-268) holds the shared classes, plain and glass: `.g-circle` (U3), `.g-pill`,
  `.card-head` + `.card-title` (U4, U19) and `.sheet-inset` (U2). A view's own CSS only places them.

## Rules

### Look

| # | Rule | Check |
|---|---|---|
| U1 | Apple Maps iOS 26 is the reference. Compare against real screenshots, low / mid / up, before proposing a change. | eye |
| U2 | One inset in a card: 16 px from the card's edge, for header circles, chips, buttons and inner cards. | auto |
| U3 | A round button in a card is `.g-circle`: 38 px glass circle, 44 px tap area, 20 px icon in the text colour. Never a `.btn` size: `min-height` and `padding` are reset. | auto |
| U4 | Titles are small and centred: 17 px on the buttons' row at low and mid, 24 px on their own row at up. At low and mid a long name shrinks to a floor (14 px), then "…": the header keeps its height. At up a long name may wrap to a second line; that one line is the only height a name may add. | auto |
| U5 | Low is one row, centred in the card, as tall as the buttons. Buttons and actions appear from mid. | auto |
| U6 | Chips fill their row from mid, with the same inset (U2). At low they are the small badges under the name. | eye |
| U7 | Glass is clear: a light tint and a light blur (DESIGN §4 "Glass target"). The sheet takes a medium tint and blur so its text stays readable over the map (TEL-375). Light mode gets a little more shadow on buttons. | eye |
| U25 | A row where you pick one of a few (the stop's line chips, a segmented control in Settings, the theme row in the menu, a line's directions) is one glass capsule with the lens of U24. The chips have no pill of their own: the lens is the only pill. Capsule 62 px tall, the pill 54, 4 px around it. With reduced transparency or more contrast: separate solid pills, no lens. The trip's options are not such a row: they are cards, one per option, as in Apple Maps (U1); the first is «Προτεινόμενο» (TEL-176). | eye |

### Motion

| # | Rule | Check |
|---|---|---|
| U8 | A drag-linked change is a `transform` or `opacity` driven by `--l` / `--u` (from `--sheet-t`). Never a font size or a layout property per frame. Text grows with `scale`, its line box stays fixed. | auto |
| U9 | The sheet's measured layout (anything above `[data-peek-end]` / `[data-mid-end]`) never changes as a function of `--l`. Layout may change only while up or held, and is put back on `sheet:leave-full`. | auto |
| U10 | A discrete layout jump (a title moving to its own row) hides in a short blur (0.18 s). | eye |
| U11 | Things over the map move with the sheet on every frame: no CSS transition on their `transform`. | auto |
| U12 | A glass (`backdrop-filter`) layer never fades: the map capsule stays opaque and the sheet slides over it past mid. | auto |
| U13 | Between low and mid the map glides to the focus (the user in search mode, the stop or pin in location mode), and following the user stops. | eye |
| U14 | Up from mid is quicker than the other moves (spring response 0.3). | auto |
| U15 | The installed app keeps `apple-mobile-web-app-status-bar-style: default`. No `black-translucent` without a fix proven on a real iPhone. | auto |
| U24 | A chip lens held on the selected chip turns into a clear bubble that follows the finger (`translate` only) and magnifies what is under it, drawn as chosen; the real chips under it are hidden, so nothing shows twice; the row grows a little while held and the bubble gives a little past the first and last chip; released, it glides to the nearest chip in about 0.3 s and picks it. A tap on another chip sends the bubble there on a spring (a little overshoot), then it closes into the pill. At rest it is a solid pill, the only pill: the chips sit in one glass capsule (as the GitHub app's tab bar), which fades with them at low. Reduced motion: no bubble, no follow. | eye |

### Measuring in JS

| # | Rule | Check |
|---|---|---|
| U16 | Measure with transitions off (`style.transition = 'none'`), or reduced motion returns the old value. | eye |
| U17 | Measure again when a font finishes loading (`document.fonts` `loadingdone`), not only on `fonts.ready`. | eye |
| U18 | Measure transformed things from an untransformed ancestor (`getBoundingClientRect` includes transforms). | eye |
| U19 | A view's title uses a two-class selector (`.sheet-content h1` sets font and line height). | auto |
| U20 | Nothing that must be tapped is clipped by a scroller, tap areas (`::after`) included. | auto |

### Process

| # | Rule | Check |
|---|---|---|
| U21 | Every visual change: `npm run shots` for low / mid / up × light / dark × EL / EN, on a striped background (the map is blocked in the cloud). | eye |
| U22 | Elements are named with the numbered UI map (`npm run shots -- --annotate`, DESIGN §9). | eye |
| U23 | Then Kostas on his iPhone. What only a phone shows becomes a `device-test` issue (CLAUDE.md rule 9). | eye |

## Checklist for a PR that changes the UI

- [ ] Every rule U1–U25 holds for what this PR touches, or the PR lists the exception and why.
- [ ] No new size, inset or colour where a kit class or token exists.
- [ ] Shots attached (U21), elements named from the UI map (U22).
- [ ] Device checks for Kostas written as a `device-test` issue (U23).

## Bypass (only Kostas)

Kostas may try something that breaks the protocol:
- He writes **"UI bypass"**. The work goes on a branch `kostas/ui-exp-*`, its PR gets the label `ui-experiment`, and it is
  **never merged as it is**. What it proves comes back as a rule change (below) or as a normal PR.
- Claude never bypasses by itself. When Claude proposes a change that breaks a rule, it names the rule (e.g. "breaks U4")
  and reminds Kostas of the bypass.

## Changing the rules

- A session that finds a new rule writes it as a finding. It goes in **only with Kostas's approval**, as a new version
  (v0.2, v0.3…), with a line in the history below.
- A rule is never removed or weakened to make a PR pass.

## History

- **v0.1** (2026-11-02, TEL-245): rules U1–U23 from DESIGN §10.
- **v0.2** (2026-11-10, TEL-269, Kostas): U4 at up lets a long name wrap to two lines (the header grows by that line
  only); low and mid keep the floor and "…".
- **v0.3** (2026-11-15, TEL-315, Kostas): U24, the chip lens that follows the finger (like the iOS 26 tab bar).
- **v0.4** (2026-11-15, TEL-334, Kostas): U25, every pick-one row is one glass capsule with the lens (from TEL-315).
- **v0.5** (2026-12-15, TEL-176, Kostas): U25 no longer covers the trip's options: they are cards (TEL-451 mockup A).
