# CI, merge window and deploys

This doc covers the GitHub workflows, the merge window, and how the site, the previews and the API worker get deployed. It is Fanis's area (`.github/`).

## 1. Workflows

All files are in `.github/workflows/`.

| File (name) | Runs when | What it does | PR comment / artifacts |
|---|---|---|---|
| `test.yml` (Test) | every PR, or by hand | Checks out full history, then: secret scan of every commit with gitleaks (config `.gitleaks.toml`), `npm ci`, installs Chromium, `npm test` (unit + Playwright smoke), `npm run check:i18n`, and `wrangler deploy --dry-run` for the worker (builds it, deploys nothing). Language is set to Greek because tests read Greek text. | No comment. On failure it uploads `playwright-results` (14 days). |
| `lighthouse.yml` (Lighthouse) | every PR, or by hand | Serves `web/` and runs Lighthouse 11.7.1 on `?demo` home and stop 1011 (performance, accessibility, PWA). Report only: low scores never fail it, a crash does. | Posts or updates one PR comment with the scores (not on fork PRs). Uploads `lighthouse-reports` (14 days). |
| `merge-window.yml` (Merge window) | PR opened/updated/reopened/ready, on a schedule, or by hand | Sets the commit status `merge-window` (section 3). | None. |
| `pages.yml` (Pages) | a published Release with a tag like `v0.9.1`, or by hand from such a tag | Checks the tag, stamps the service worker cache, uploads `web/`, deploys GitHub Pages (section 9). | None. |
| `worker-deploy.yml` (Worker deploy) | push to `main` that touches worker files (staging), a published Release (production), or by hand | Deploys the API worker (sections 6 and 9). | None. |
| `health-check.yml` (Health check) | every 10 min, or by hand | Runs `scripts/health-check.mjs` (section 11). | Posts to Slack #alerts only when a check breaks or is fixed. |
| `cf-usage.yml` (Cloudflare usage) | the 1st of each month, or by hand | Runs `scripts/cf-usage.mjs` (section 12). Read-only. | Posts one message to Slack #alerts. |
| `done-feed.yml` (Done feed) | every day at 21:00 Athens, or by hand | Runs `scripts/done-feed.mjs` (section 13). Read-only on Notion. | Posts to Slack #09-done: the Done cards not posted yet; after Sunday 21:00 also the week's ranking. |
| `merged-feed.yml` (Merged feed) | a PR merged into `main` or `dev` | Posts one line with the PR author tagged (section 15). No checkout, no permissions. | Posts to Slack #03-github-feed. |
| `usage-report.yml` (Usage report) | every Sunday afternoon, or by hand | Runs `scripts/usage-report.mjs` (section 16). Read-only. Its log shows no numbers. | Posts one message to a private Slack channel (Kostas, Amarildo, Fanis). |
| `timetable-watch.yml` (Timetable watch) | every morning once switched on, or by hand | Runs `scripts/timetable-watch.mjs` (section 17). Changes no data. | Posts to Slack #07-alerts only when the operator's site changed or could not be read. |

## 2. Required checks before a merge

- The project rules name two required checks: `test` (the Test workflow) and `merge-window`.
- Lighthouse is not required. It only reports.
- Branch protection is a GitHub setting. It cannot be confirmed from the repo files, so check it in the repository settings if it matters.
- Only Kostas merges. `.github/CODEOWNERS` makes him the reviewer of every file. That becomes mandatory only if the branch ruleset has "Require review from Code Owners".
- Every PR uses `.github/pull_request_template.md`: task id, what changed, why, how it could break, screenshots from a phone, how it was tested.
- Before opening a PR, merge `main` into your branch, so the checks run against the current `main`.

## 3. Merge window

- No merges into `main` on Monday to Friday from 08:30 to 17:30 Athens time. The team's agreement is "nothing lands after 09:00"; the status closes at 08:30 so that a late GitHub cron run still closes it in time.
- The workflow computes Athens time itself and sets the status `merge-window` on the PR head commit. Open: `success`, "Merging is open". Closed: `pending`, "Closed until 17:30 (Athens). Use auto-merge to queue this PR."
- It runs on PR events and on a schedule. The cron lines are in UTC so both Athens offsets are covered; the job decides by Athens time. Close runs: 08:31 and 08:46. Open runs: 17:31 and 17:41 (two each, in case one is dropped). Scheduled runs update all open PRs that target `main`.
- A PR that is ready during the day gets "Enable auto-merge". It merges by itself after 17:30, once the status turns green.
- Holidays: add dates (`YYYY-MM-DD`, comma-separated) to the repository variable `MERGE_WINDOW_HOLIDAYS`. On those days the window stays open.
- To open it at once: Actions, Merge window, Run workflow.
- The job is called `stamp` on purpose. A check run named `merge-window` would satisfy the required check even while the status is pending.

## 4. The site

- Repo: https://github.com/CostGal/patra-bus. Site: https://costgal.github.io/patra-bus/.
- The site changes only when a Release is published (section 9). Then `pages.yml` uploads only `web/` to GitHub Pages. A merge to `main` does not change the site. The tests do not gate the deploy; they gate the merge.
- Between releases, `main` is not shown on the site. A change is seen on its PR preview (section 5).
- If the deploy step fails (GitHub sometimes says "No artifacts named github-pages" right after a good upload), the job waits 30 s and tries once more by itself. If that fails too, start a new run from the same tag: Actions, Pages, Run workflow, "Use workflow from", Tags, the release tag. Do not use "Re-run failed jobs": it fails with "Multiple artifacts named github-pages".
- The site lives under the subpath `/patra-bus/`. So paths inside `web/` stay relative (`./data/…`, `sw.js`, `start_url: "./"`). A path that starts with `/` would point at the wrong place.

## 5. PR previews and cache stamping

- Each PR gets a preview from Cloudflare Workers Builds, project `patra-bus-dev`. It reads the root `wrangler.jsonc` and serves the static files in `web/`.
- That project is not the API worker. Previews call the production worker `patra-bus`, whose `ALLOWED_ORIGIN` accepts `https://*-patra-bus-dev.patra-bus.workers.dev` (see `docs/WORKER.md`, section 6).
- Reports sent from a preview get the prefix `[preview]` in Notion. Counters ignore previews.
- The root `wrangler.jsonc` only affects the Cloudflare build. Every npm script names its config file, so local runs do not use it.
- `scripts/stamp-cache.mjs` rewrites the `CACHE` line in `web/sw.js` to `patra-bus-<first 8 characters of the commit>`. Since TEL-406 it also writes the commit into `APP_BUILD` and, on a release tag like `v0.9.2`, the version `0.9.2` into `APP_VERSION` (both in `web/js/i18n.js`). So the live site always shows the release it came from, at the bottom of Settings («Εφαρμογή 0.9.2 (abcd1234) · Διακομιστής 0.9.2 (abcd1234)»). A preview keeps the committed number. The worker gets the same two values from `worker-deploy.yml` (`--var APP_RELEASE`, `--var APP_BUILD`) and returns them on `GET /version`. `pages.yml` runs it before upload. The Cloudflare preview build is meant to run it too; that build command is a Cloudflare dashboard setting and is not visible in this repo. The committed file keeps its old value, so nobody edits `CACHE` by hand and PRs do not collide on it. A new file in `web/` still has to be added to the SHELL list in `sw.js`.

## 6. Worker deploy

The only way the API worker is deployed is the Action "Worker deploy". Nobody runs `wrangler deploy` from a computer, not even for staging. (The comment in the root `wrangler.jsonc` that says "deployed by hand" is out of date.)

- Staging: it deploys by itself after a push to `main` that changes one of these paths: `worker/**`, `web/js/arrivals.js`, `web/js/cities.js`, `web/js/report.js`, `web/js/route.js`. So staging follows `main`. By hand: Actions, Worker deploy, Run workflow, pick any branch, target `staging`. Anyone with write access may do it. A merge to `main` overwrites a branch that someone put on staging by hand, so say it in the team chat when you test there. It goes to the worker `patra-bus-staging` (https://staging-api.projectcodehq.com, and still https://patra-bus-staging.patra-bus.workers.dev) with its own KV, Durable Objects and secrets (`[env.staging]` in `worker/wrangler.toml`).
- Production: only from a published Release (section 9). The `check` job refuses a production run that is not on a tag like `v0.9.1`, or whose commit is not in `main`. A merge to `main` does not reach production. By hand it runs only from such a tag (the rollback in section 9).
- Then it waits for approval in the GitHub Environment `production`. Kostas approves. Without the approval, the worker stays behind the site.
- The deploy step needs `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` in the matching GitHub Environment. It fails with a clear message if the token is missing. `wrangler deploy` does not change the worker's own secrets.
- One deploy per target at a time; a newer one waits.
- Order for a worker change: run it locally (`npm run dev:worker`), then deploy the branch to staging, then merge the PR (staging now has `main`), then publish a Release and approve production.
- Staging and production share the daily free-plan limits of one Cloudflare account, so heavy staging tests use up production's quota.

## 7. Session start hook

`.claude/settings.json` has a `SessionStart` hook (matcher `startup`, timeout 600 s) that runs `node scripts/session-start.mjs`. The script makes sure `npm test` can run:

- It runs `npm ci` only if `node_modules` is missing (a new worktree). An existing checkout is never touched. If `npm ci` fails on a local machine, it prints a hint and goes on.
- In a cloud session (`CLAUDE_CODE_REMOTE=true`) it also installs Chromium for Playwright. Locally, Playwright shares one Chromium.

## 8. Same-bus watcher (removed)

The same-bus watcher was removed in TEL-277. The section number stays so other docs keep pointing at the right sections.

## 9. Releases: how users get a change

Users get a change only when a GitHub Release is published (TEL-211). A merge to `main` updates staging only.

How to publish:

1. GitHub, Releases, "Draft a new release".
2. "Choose a tag": type a new tag, `v` and three numbers (for example `v0.9.1`), and pick "Create new tag on publish". Target: `main`.
3. Title: the tag, plus a few words if you like. Press "Generate release notes".
4. Leave "Set as a pre-release" off. A pre-release deploys nothing.
5. "Publish release". Kostas presses it. Anyone may prepare the draft ("Save draft"); a draft deploys nothing.

What happens next:

- `pages.yml` runs at once and the site changes.
- `worker-deploy.yml` waits in the Environment `production`. Kostas opens the run in Actions, "Review deployments", approves. Until then the site is ahead of the worker.
- Both run on every release, also when only one of the two changed.
- In both, the `check` job runs first. It fails, and nothing is deployed, when the tag is not `v` and three numbers or its commit is not in `main`.
- Check after: https://costgal.github.io/patra-bus/ and https://api.projectcodehq.com/health (the old https://patra-bus.patra-bus.workers.dev/health still answers; TEL-435). The custom domain `api.projectcodehq.com` comes with the first Release after TEL-435.
- Each of the two posts one line to Slack #deploys (Telematica Bot, repository secret `SLACK_DEPLOY_WEBHOOK`) when it ends: ✅ uploaded or ❌ not, with links to the run and the release (TEL-434). Staging deploys post nothing. A run waiting for approval posts nothing until it is approved.
- Editing or deleting a release later deploys nothing and undoes nothing.

Release notes for riders (TEL-24):

- A routine on claude.ai/code/routines (owner: Fanis) starts when a release is published. Trigger: GitHub event «Release published» on `CostGal/patra-bus`. Connectors: GitHub, Slack.
- It writes a short «What's new» for riders, in Greek and English, and posts it as a reply in the thread of the «✅ Ιστοσελίδα vX.Y.Z» line in `#02-deploys`. Someone copies it to the beta testers by hand.
- It reads the PRs merged into `main` since the previous release, and for a big release also the PRs merged into `dev` (section 14).
- It opens no PR and changes nothing in the repo or the release. The in-app «Τι νέο» screen comes in 1.0, on its own card.
- If the ✅ line is not there after 15 minutes (or it is ❌), it posts to `#08-claude` instead, in a thread «TEL-24 · Release notes vX.Y.Z».
- To change what it does, change the prompt below in a PR first, then paste it into the routine.

Routine prompt:

```
A release of CostGal/patra-bus was just published. Do only the steps below.

1. Read the release: its tag (vX.Y.Z) and its text. Find the previous published release. List the PRs merged
   into main between the two tags (title and description of each).
   If one of them is a PR from the branch dev into main, also list the PRs merged into dev after the previous
   release and before that PR was merged: they hold the real changes. Skip PRs from main into dev (they only
   copy main into dev, so those changes are already in the list).
2. Write "What's new" for people who ride the bus, not for developers:
   - Greek first, then English. At most 4 bullets each.
   - Only changes a rider can notice. Plain words, no technical terms (no server, cache, API, worker, PR, deploy).
   - Natural Greek, as a Greek speaker would say it, not a translation from English.
   - If nothing changed for riders: one line «Βελτιώσεις στο παρασκήνιο, τίποτα νέο στην οθόνη.» /
     "Behind-the-scenes improvements, nothing new on screen."
   - No names of people, no PR numbers, no links except the release link at the end.
   Format:
   Τι νέο στην έκδοση X.Y.Z
   • ...
   What's new in version X.Y.Z
   • ...
   <release link>
3. In Slack channel #02-deploys (C0CN0KAC4QZ), find the message from Telematica Bot that starts with
   "✅ Ιστοσελίδα vX.Y.Z" for this tag. If it is not there yet, wait 3 minutes and look again, up to 15 minutes.
4. If you found it: post the text as a reply in its thread. Nothing else in #02-deploys.
   If not (or the line is ❌): post in #08-claude (C0CPV707S74) a new message
   "TEL-24 · Release notes vX.Y.Z", say in one line that the ✅ line was not found, and put the text in its thread.

Never: open a PR or issue, push, edit or comment on the release, post in any other channel, mention anyone,
or write secrets or tokens anywhere.
```

How to roll back to the release before:

1. Actions, Pages, "Run workflow", "Use workflow from": tab Tags, pick the older tag (for example `v0.9.0`), Run.
2. Actions, Worker deploy, "Run workflow", the same tag, target `production`, Run. Kostas approves.

Limits of the rollback:

- It works for tags made after TEL-211 was merged. A run from a tag uses the workflow file as it was at that tag.
- The worker cannot go back past a Durable Object migration (`[[migrations]]` in `worker/wrangler.toml`). Then fix it on `main` and publish a new release.
- The other way is always open: a PR that reverts the change, then a new release (for example `v0.9.2`).

Settings this needs (GitHub, Settings, Environments; Kostas). They cannot be confirmed from the repo files:

- `production` and `github-pages` must allow tags `v*` under "Deployment branches and tags". If they allow only the branch `main`, a release run is refused.
- `github-pages` has no reviewer unless one is added there. Without one, whoever publishes a release changes the site with no approval step.

## 11. Health check (TEL-428)

`health-check.yml` runs `scripts/health-check.mjs` every 10 minutes (GitHub can run a scheduled job a few minutes
late). It looks at production from outside, like a user, and posts to the Slack channel **#alerts** only when
something changes: 🔴 when a check fails **2 runs in a row** (so a deploy in progress does not alert), 🟢 once when
it works again, with how long it lasted. A problem that stays is not repeated.

| Check | Fails when | First thing to look at |
|---|---|---|
| `site` | `https://costgal.github.io/patra-bus/` does not answer 200 | GitHub status, the last «Pages» run |
| `worker` | the worker's `/health` does not say ok, at `api.projectcodehq.com` or at the old `patra-bus.patra-bus.workers.dev` (TEL-435) | Cloudflare dashboard, the last «Worker deploy» run |
| `nobeacon` | `api.projectcodehq.com` sends a `NEL` or `Report-To` header (CLAUDE.md rule 4) | Cloudflare dashboard → projectcodehq.com → Network → Network Error Logging: Off |
| `versions` | `APP_VERSION`/`APP_BUILD` in the live `js/i18n.js` differ from `app`/`build` in the worker's `/version` | a Release where only one of «Pages» and «Worker deploy» finished: run the other one again from the tag |
| `citybus` | the worker's live answer for stop 1011 is not 200 (citybus.gr down, token, or the worker) | `/stats` (`upstream_fail`), `docs/UPSTREAM-API.md` |
| `token` | a city on the worker's `/health` has no citybus token or one with under 1 hour left, so the worker's renewal timer (TEL-149) is broken. Skipped for a worker without the timer | Cloudflare → worker → Logs (`token/…: renew failed`), `docs/WORKER.md` §4 |
| `google` | Google Safe Browsing lists the site or the worker (what makes Chrome and Safari show «Deceptive website») | Google Search Console → Security issues → request a review |
| `certs` | an HTTPS certificate of any of the three hosts (site, custom domain, workers.dev) expires in under 14 days | all renew by themselves; this means a renewal broke |

- State between runs (what was already alerted) lives in the Actions cache (`.health/state.json`); if it is lost,
  the worst case is one repeated message.
- The `citybus` check is one live request per run through our worker: at most one citybus.gr call per 10 min, only on
  a worker cache miss, so it counts in `upstream` and in stop 1011's delay stats like any user.
- Secrets (repository, Kostas): `SLACK_ALERTS_WEBHOOK` (without it the run only prints) and `SAFE_BROWSING_KEY` (a free
  Google Cloud API key with only «Safe Browsing API» enabled; without it the `google` check is skipped).
- Try it by hand: Actions → «Health check» → Run workflow (tick «Dry run» to post nothing, or «test» to send only one test message to #alerts and #deploys). Locally:
  `node scripts/health-check.mjs --dry`.
- GitHub turns off scheduled workflows after 60 days without any commit in the repo; it emails the repo owner first.

## 12. Cloudflare usage (TEL-25)

`cf-usage.yml` runs `scripts/cf-usage.mjs` on the 1st of each month (and by hand). It reads the last 30 full days
of usage from Cloudflare's GraphQL Analytics API and posts **one** message to Slack **#alerts**: one line per metric
with the worst day against the free plan's daily limit, the daily average and, where Cloudflare splits it by worker,
the staging share. 🟢 under 70%, 🟡 from 70%, 🔴 from 90%. ⚪ means that metric could not be read.

- Free limits are per account and per UTC day, so production and staging count together.
- Limits checked in the Cloudflare docs on 2026-12-05: Workers requests 100,000/day; KV reads 100,000/day; KV writes,
  deletes and lists 1,000/day each; Durable Objects requests 100,000/day and duration 13,000 GB-s/day. If Cloudflare
  changes them, change `METRICS` in the script.
- Secrets (repository, Kostas): `CLOUDFLARE_USAGE_TOKEN` (an API token with only «Account Analytics: Read», nothing
  else, so it can read numbers and change nothing) and `CLOUDFLARE_ACCOUNT_ID`. These are repository secrets, separate
  from the deploy token in the `staging`/`production` Environments. `SLACK_ALERTS_WEBHOOK` as in section 11.
- The run turns red only when no metric can be read (wrong token or account id).
- Try it by hand: Actions → «Cloudflare usage» → Run workflow (tick «Dry run» to post nothing). Locally:
  `CLOUDFLARE_USAGE_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… node scripts/cf-usage.mjs --dry`.

## 13. Done feed (TEL-454)

`done-feed.yml` runs `scripts/done-feed.mjs` every day at 21:00 Athens (two crons, 18:03 and 19:03 UTC, for summer and
winter time) and by hand. It reads the Telematica cards of Code Tasks in Notion that are **Done** and posts to Slack **#09-done**.

**It never trusts the clock (TEL-460).** GitHub can start a scheduled run hours late (6/12 the evening runs started
at 02:04 and 03:00 and the old hour check skipped them, so nothing was sent). The script keeps a small state in the
Actions cache (`.done-feed/state.json`: when it last posted, which cards it posted in the last 30 days, which week it
ranked) and sends whatever is still unsent, whenever it runs. A scheduled run skips only when it is too early (12:00 to
20:59 Athens: the winter 20:03 line) or when a post was made in the last 12 hours (the summer 22:03 line, or the second
late run). A late run's message still names the evening it belongs to. Without a state (first run, or cache lost) it
starts from 21:00 the day before. To catch up by hand: Run workflow with «since», e.g. `2026-12-06T09:00` (Athens time).

- every evening, if any card became Done and was not posted yet: one short line per person, ✅ cards closed and
  🔄 cards still open (In progress or In review), and a link to Code Tasks. No card list: it is meant to be read at a glance;
- after **Sunday** 21:00 (once, even if the run is late), also the **ranking** of the week (the 7 days up to 21:00 Sunday), one line per person with ✅, ⭐ points
  and 🔄. Points come from the size of the card's PR (field `PR`), counted automatically: lines added + removed,
  without generated data and lock files (`SKIP` in the script): up to 50 → 1, up to 300 → 2, more → 3. A card without a PR counts 1; a card without an
  Owner counts for nobody. Both are named.
- **Credit = the card's `Owner`**, the person who did the work. Review and merge give no credit. Rule: `docs/WORKFLOW.md`.
- **Never counted twice** (TEL-477): a card posted once is written in the state and not posted again; the state also
  keeps when it began (`since`), and nothing closed before that is posted.
- When a card closed: its last edit, if that was on its `Completed on` day (or it has none); otherwise 20:59 Athens on
  its `Completed on` day. That time decides the week of the ranking; the evening message goes by the list of posted
  cards, so a card is sent once, even if it is edited again.
- Nothing to post → no message. The run turns red only when Notion cannot be read or Slack refuses the message.
- Secrets (repository, Kostas): `NOTION_TASKS_TOKEN` (a Notion integration with **read** access, connected to the Code
  Tasks database only) and `SLACK_DONE_WEBHOOK` (an Incoming Webhook of the Slack app for #09-done).
- Try it by hand: Actions → «Done feed» → Run workflow (choose day/week, tick «Dry run» to post nothing). Locally:
  `NOTION_TASKS_TOKEN=… node scripts/done-feed.mjs --week --dry`.

## 14. The `dev` branch for a big release (0.9.6)

Kostas, 2026-12-06: a big release (0.9.6, the smart A→B planner, TEL-451) is built on a long-lived branch `dev`,
the way the glass UI was built on its own branch before it went to `main` (TEL-83, PR 102).

- `dev` started from `main` on 2026-12-06. It is protected like `main`: no direct push, no delete, PR with Kostas's review. Only Kostas merges into it.
- Every card of the big release: branch `<who>/TEL-<id>-<slug>` from `dev`, PR with base `dev`. The usual checks (`test`, `merge-window`, Lighthouse, the Cloudflare preview) run on it as on any PR.
- Only finished work goes into `dev` (or work hidden behind a switch). Half-done work stays on its own branch. Each PR is first tried on its own preview and needs `test` green; then Kostas merges. So two people can work on `dev` at the same time: one person's unfinished work never breaks the other's tests, and each tests their own changes on their own preview.
- Small fixes for users still go to `main` as before. Whoever merges one also opens a PR `main` → `dev` (or merges `main` into `dev` in the next card's PR), so `dev` never falls behind.
- Fixed test address: Cloudflare Workers Builds gives the branch its own preview alias, `https://dev-patra-bus-dev.patra-bus.workers.dev/` (`?demo` works there too). It updates after each merge into `dev`. Like every preview it calls the production worker (section 5).
- Worker changes of the big release: test them on staging by hand (section 6: Actions, Worker deploy, Run workflow, branch `dev`, target `staging`). A merge to `main` puts staging back on `main`.
- When `dev` is ready: one PR `dev` → `main`, Kostas says «merge», then the Release (section 9). After that `dev` is reset to `main` for the next big release, or deleted.

## 15. Merged feed (TEL-445)

`merged-feed.yml` runs when a PR is **merged** into `main` or `dev` (a PR closed without merge posts nothing) and posts
one line to Slack **#03-github-feed**: the branch, the PR with its link, and the PR author **tagged** in Slack. If someone
else merged it, their GitHub name follows, without a tag. It complements the official GitHub app in the same channel,
which cannot tag people.

- GitHub login → Slack id is a small list in the workflow (`slack_id`): CostGal, ksainis2002-coder, fanistsob2001.
  A new person: add a line there. Their Slack id: profile → ⋮ → «Copy member ID». An unknown login shows as plain text.
- Secret (repository, Kostas): `SLACK_GITHUB_FEED_WEBHOOK`, a Slack Incoming Webhook for #03-github-feed. Without it
  the run only prints the line. The run never fails because of Slack.
- GitHub runs the copy of the workflow that is in the PR's target branch, so `dev` needs the file too (it gets it
  when `main` is merged into `dev`).
- Check: the next merge shows in #03-github-feed with the author tagged; the line is also in the run's log.

## 16. Usage report (TEL-466)

`usage-report.yml` posts the week's usage numbers per city to a **private** Slack channel with only Kostas, Amarildo and Fanis
(CLAUDE.md rule 4). It reads `GET /api/admin/counts`, the same answer the `/stats` page draws, so the numbers match.

- When: Sunday 13:07 and 14:07 UTC (15:07 / 16:07 Athens in winter, 16:07 / 17:07 in summer), before the 17:00
  meeting. The first run that starts posts; the other is skipped. The Monday of the last week posted is kept in the
  Actions cache. The manual button («Run workflow») always posts fresh numbers.
- GitHub can start a scheduled run many hours late (14/12/2026: Sunday's runs started Monday 06:21 Athens). A
  scheduled run that starts on Monday reports the week that just ended (Monday to Sunday), not the new week.
- Message, for Patras and Corfu: active devices this week (Monday to now) against last week, new devices and installs
  this week, active devices this month so far, and the last 8 weeks of active devices on one line. Weeks are added up
  from the 60 days of the answer; a week before them shows «–».
- TEL-467: «Ξαναμπήκαν: N από M (P%)» per city: of this week's active devices (M), those also active the week before
  (N, `returned_week`); «—» when M is 0 or there is no data. Same rule as «Came back» on `/stats`: counted only from
  the first day of the answer with any `returned_week`. The first 1–2 weeks after the Release it comes out a little
  low: some devices still run the old version, and if the Release is out mid-week, devices that already sent
  `active_week` that week send no `returned_week` until the Monday. It is not a fall.
- **The repo is public, so the log is public.** The script never prints a number, the message or the answer body:
  only `sent`, `skipped` or an error status.
- Claude gets fresh numbers by starting the manual run and reading the channel with Kostas's Slack connector. It never
  holds `STATS_TOKEN`.
- Secrets (repository, Kostas): `STATS_TOKEN` (the same value as the worker secret) and `SLACK_USAGE_WEBHOOK` (an
  Incoming Webhook of the private channel). Missing either one makes the run red.

## 17. Timetable watch (TEL-516)

`timetable-watch.yml` runs `scripts/timetable-watch.mjs` once a day (05:23 UTC, 07:23 or 08:23 Athens). It reads the
public pages of the Patras operator (astikopatras.gr), compares their visible text with the last time each one was read
and posts one message to Slack **#07-alerts** when something changed. A day without change posts nothing. It uses no
Claude and **never changes the app's data**: a person looks and decides.

- **Switch:** the scheduled run is skipped until Kostas sets the repository **variable** `TIMETABLE_WATCH` to `on`
  (Settings → Secrets and variables → Actions → Variables). Delete it to switch the watch off.
- Pages: the home page (notices and the latest four announcements), the list of lines, and each line page found in that
  list (23 on 2026-12-25). The announcements page itself is not read: it shows a bot check, and the home page has its
  newest titles. The text inside an announcement is not read either, only its title.
- One request per page per day, 5 seconds apart. **The bot check («One moment, please») is never worked around.** Such
  a page counts as not read; after 3 in a row the run stops asking. Pages that were read last time go first.
- «Δεν μπόρεσα να διαβάσω, δες το εσύ»: a page not read for 2 days in a row, then a reminder every 7 days. When no page
  at all can be read, it says so on the first day. When the page opens again it is compared with the last text we had.
- State (the text of each page) lives in the Actions cache (`.timetable-watch/state.json`). If it is lost, the next
  message says the watch starts again from today, so a gap is never hidden.
- If Slack does not take the message, the run turns red and saves nothing, so the next day finds the change again.
- Not covered: Corfu, a strike announced only elsewhere, changes inside images, the older tables hidden in the page.
- Secret: `SLACK_ALERTS_WEBHOOK` (already set, section 11). No new one.
- After a message: open the page, and if the times changed, update the timetable data by hand with a card.
- By hand: Actions → «Timetable watch» → Run workflow («Dry run» is ticked: it posts and saves nothing). Locally:
  `node scripts/timetable-watch.mjs --dry`. Both read the site again, so not many times a day.
