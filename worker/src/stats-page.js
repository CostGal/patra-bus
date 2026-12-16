// The private /stats page (TEL-392): a static HTML page with the token form and the charts. Two tabs: «Usage» and
// «Data quality» (TEL-396: the worker's calls to citybus.gr, failures, live and scheduled arrivals, live share).
// It holds no data and no secret; with the right token it calls GET /api/admin/counts (admin.js) and draws the answer. English only (Kostas,
// 2026-11-27): CLAUDE.md rule 3 is for the app, not this page.
//
// /stats#demo shows made-up numbers made in the page itself: it never calls the API, the token form is gone, a DEMO
// badge and banner stay on screen, and leaving the demo empties the page, so fake and real numbers never mix. The
// fragment (#demo) never reaches the server, and the token never goes in a URL.
//
// The browser code is the functions below, written as normal JS and put into the page as source (Function#toString).
// It must not contain the text "</script>". When wrangler bundles the worker it keeps function names (esbuild
// keepNames) by adding calls to a helper `__name` inside these functions; the browser has no such helper, so the page
// defines a do-nothing one first. tests/admin.test.mjs bundles the worker the same way and runs the demo.
import { CITIES } from '../../web/js/cities.js';

// What the page shows for each metric. `meaning` is the line under a headline number; `up` says what a rise means:
// 'good' (green up, orange down), 'warn' (orange up, green down) or 'neutral' (grey either way). A metric that is not
// here (a new one before its labels are added) still shows, under its code, in grey, on «Usage». `hidden`: metrics
// on the whitelist that the page leaves out (none since TEL-488 PR C, which shows `push`).
// `groups`: the metrics of each tab, in card order. «Data quality» (TEL-396) has the worker's own counters and one
// share worked out in the page (`ratio`: num / (num + the rest of den)); its metrics never show on «Usage».
// TEL-467: «Usage» has one share too, «Came back» = returned_week / active_week. `since`: the days before the first day
// with any `since` metric (all cities) count as no data (— ), so the weeks before returned_week existed never show as
// 0% or as a fall. `top`: the share axis is 0-100%. `cardless`: stored metrics shown only through a share card; they
// stay in the day details and the raw tables.
export const LABELS = {
  metric: {
    feedback: 'Feedback', open: 'Opens', install: 'Installs', push: 'Push',
    new_device: 'New devices', active_week: 'Active this week', active_month: 'Active this month',
    came_back: 'Came back', returned_week: 'Came back (devices)',
    live_share: 'Live share', upstream: 'Citybus calls', upstream_fail: 'Failed calls', live_arr: 'Live arrivals', sched_arr: 'Scheduled arrivals',
    fail_rate: 'Failure rate',
  },
  meaning: {
    open: 'Devices that opened the app, once a day each; a device used every day counts 7 times.',
    install: 'First launch as an installed app, once per device.',
    new_device: 'Devices that opened the app for the first time ever, once per device.',
    active_week: 'Devices counted on their first open of each week (Monday to Sunday): a week of days adds up to that week\'s active devices.',
    active_month: 'Devices counted on their first open of each calendar month: a month of days adds up to that month\'s active devices.',
    came_back: 'Of the devices active in a week, the share that was also active the week before. — before the first day it was counted (TEL-467).',
    feedback: 'Problem reports sent from the form. Up is a warning.',
    push: 'Notifications sent: arrival reminders and get-off alerts the push service accepted (TEL-488).',
    live_share: 'Of the arrivals the worker sent, the share with a real bus on the map. The rest were timetable only.',
    upstream: 'Real calls to citybus.gr for live arrivals (cache misses). Answers from the cache are not counted.',
    upstream_fail: 'Calls to citybus.gr that failed: an error, an empty or broken answer, no token, or no answer in 8 s.',
    live_arr: 'Arrivals sent as live. It counts answers, not buses: the same bus counts again in every fresh answer.',
    sched_arr: 'Arrivals sent from the timetable only, with no bus on the map.',
  },
  up: { open: 'good', install: 'good', new_device: 'good', active_week: 'good', active_month: 'good', came_back: 'good', returned_week: 'good', feedback: 'warn', push: 'neutral', live_share: 'good', upstream: 'neutral', upstream_fail: 'warn', live_arr: 'neutral', sched_arr: 'neutral', fail_rate: 'warn' },
  order: ['open', 'active_week', 'came_back', 'active_month', 'new_device', 'install', 'push', 'feedback'],
  hidden: [],
  cardless: ['returned_week'],
  groups: { quality: ['live_share', 'upstream', 'upstream_fail', 'live_arr', 'sched_arr'], usageShares: ['came_back'] },
  ratio: {
    live_share: { num: 'live_arr', den: ['live_arr', 'sched_arr'], top: 1 },
    came_back: { num: 'returned_week', den: ['active_week'], since: 'returned_week', top: 1 },
    fail_rate: { num: 'upstream_fail', den: ['upstream'] },
  },
  cities: Object.values(CITIES).map((c) => c.id),
  city: { '': 'No city', ...Object.fromEntries(Object.values(CITIES).map((c) => [c.id, c.name.en])) },
};

// Made-up numbers in the same shape as GET /api/admin/counts, plus `demo: true`. Runs in the browser (and in tests).
// today: 'YYYY-MM-DD'. Same seed, same numbers.
export function makeDemo(today, labels) {
  let seed = 11;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const shift = (day, k) => {
    const d = new Date(day + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + k);
    return d.toISOString().slice(0, 10);
  };
  const days60 = Array.from({ length: 60 }, (_, i) => shift(today, i - 59));
  const weekend = (day) => [0, 6].includes(new Date(day + 'T00:00:00Z').getUTCDay());
  const gen = (base, amp, p, bump) => days60.map((day, i) =>
    rnd() < p ? Math.max(0, Math.round(base + amp * rnd() + (i >= 53 ? bump : 0) - (weekend(day) ? base * 0.15 : 0))) : 0);
  const [patra, corfu] = labels.cities;
  const series = {
    open: { [patra]: gen(48, 22, 1, 9), [corfu]: gen(6, 7, 1, 1) },
    install: { [patra]: gen(0.6, 2.4, 0.5, 0), [corfu]: gen(0.2, 1, 0.2, 0) },
    new_device: { [patra]: gen(1, 4, 0.8, 2), [corfu]: gen(0.3, 1.5, 0.4, 0) },
    feedback: { [patra]: gen(0.4, 1.2, 0.25, 0.8), [corfu]: gen(0.2, 0.8, 0.1, 0), '': gen(0, 1, 0.05, 0) },
  };
  // TEL-397: first open of the week / month peaks on Monday / the 1st and fades through the period.
  const sinceStart = (day, kind) => (kind === 'week' ? (new Date(day + 'T00:00:00Z').getUTCDay() + 6) % 7 : Number(day.slice(8, 10)) - 1);
  const active = (base, kind) => days60.map((day) => Math.round(base * (0.5 + 0.3 * rnd()) / (1 + sinceStart(day, kind))));
  series.active_week = { [patra]: active(70, 'week'), [corfu]: active(9, 'week') };
  series.active_month = { [patra]: active(110, 'month'), [corfu]: active(14, 'month') };
  // TEL-467: about 55-65 % of a week's active devices came back; counted only from day 40, so the 30-day view shows
  // the days before as no data.
  const back = (s) => s.map((n, i) => (i < 40 ? 0 : Math.round(n * (0.55 + 0.1 * rnd()))));
  series.returned_week = { [patra]: back(series.active_week[patra]), [corfu]: back(series.active_week[corfu]) };
  series.feedback[patra].splice(53, 7, 1, 0, 2, 0, 1, 1, 0); // a busier week for reports, so the warning colour shows
  // Data quality (TEL-396): calls, failures (about 1-2 %, one bad day for citybus) and live / scheduled arrivals.
  const OUTAGE = 56;
  const quality = (calls, perCall, share) => {
    const up = gen(calls, calls * 0.25, 1, 0);
    const fail = up.map((n, i) => Math.round(n * (i === OUTAGE ? 0.3 : 0.01 + 0.01 * rnd())));
    const arr = up.map((n, i) => (n - fail[i]) * perCall);
    const live = arr.map((n) => Math.round(n * (share - 0.04 + 0.08 * rnd())));
    return { up, fail, live, sched: arr.map((n, i) => Math.round(n) - live[i]) };
  };
  const qp = quality(1100, 6.5, 0.7);
  const qc = quality(130, 5, 0.45);
  series.upstream = { [patra]: qp.up, [corfu]: qc.up };
  series.upstream_fail = { [patra]: qp.fail, [corfu]: qc.fail };
  series.live_arr = { [patra]: qp.live, [corfu]: qc.live };
  series.sched_arr = { [patra]: qp.sched, [corfu]: qc.sched };
  // TEL-488: notifications sent, only from day 50 (when push came); made last, so the numbers above stay the same.
  series.push = { [patra]: gen(3, 6, 0.9, 2).map((n, i) => (i < 50 ? 0 : n)), [corfu]: gen(0.3, 1.5, 0.5, 0).map((n, i) => (i < 50 ? 0 : n)) };
  for (const m of ['open', 'upstream', 'upstream_fail', 'live_arr', 'sched_arr']) { // today is not over yet
    for (const c of [patra, corfu]) series[m][c][59] = Math.round(series[m][c][59] * 0.45);
  }
  const totals = [];
  const days = [];
  for (const metric of Object.keys(series)) {
    for (const city of Object.keys(series[metric])) {
      const s = series[metric][city];
      const sum = (a, b) => s.slice(a, b).reduce((x, y) => x + y, 0);
      totals.push({ metric, city, today: s[59], d7: sum(53, 60), prev7: sum(46, 53), d30: sum(30, 60), prev30: sum(0, 30), all: sum(0, 60) + 400, series: s });
      s.forEach((n, i) => { if (n && i >= 30) days.push({ day: days60[i], metric, city, n }); });
    }
  }
  days.sort((a, b) => b.day.localeCompare(a.day));
  return { demo: true, today, days60, totals, days };
}

// Everything the page does in the browser. LABELS and makeDemo come in as arguments.
// TEL-430: the line under the token form when /api/admin/counts did not give the numbers. `status` is the HTTP status,
// or 0 when the server did not answer at all; `body` is the parsed JSON answer, or null. It reads the answer's `error`
// field first, then the status. It never shows the token: it gets only these two.
export function loginError(status, body) {
  const code = body && typeof body.error === 'string' ? body.error : '';
  if (status === 0) return 'Could not reach the server. Check your connection and try again.';
  if (code === 'stats_unavailable') return 'Stats are not set up on this server yet (no stats token). Your token was not checked. Ask whoever runs the server to set it up.';
  if (code === 'unauthorized' || status === 401) return 'Wrong token. Check it and try again.';
  if (code === 'rate_limited' || status === 429) return 'Too many wrong tokens. Wait 10 minutes and try again.';
  if (status >= 500) return 'The server had a problem (HTTP ' + status + '). Try again in a few minutes.';
  return 'Unexpected answer from the server (HTTP ' + status + ').';
}

function page(LABELS, makeDemo, loginError) {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const name = (kind, v) => esc(LABELS[kind][v] ?? v);
  const fmt = (n) => Number(n).toLocaleString('en-GB');
  const dayDate = (day) => new Date(day + 'T12:00:00Z');
  const short = (day) => dayDate(day).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const tiny = (day) => Number(day.slice(8, 10)) + '/' + Number(day.slice(5, 7));
  const long = (day) => dayDate(day).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  // Today in Athens as 'YYYY-MM-DD', from the parts, not from a locale's date format: browsers do not all write
  // en-CA dates the same way.
  const athensToday = () => {
    const p = {};
    for (const x of new Intl.DateTimeFormat('en-US', { timeZone: 'Europe/Athens', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date())) p[x.type] = x.value;
    return p.year + '-' + p.month + '-' + p.day;
  };

  // One place for what is on screen. `data` is either the API answer or the demo, never both.
  const st = { data: null, period: 7, city: 'all', metric: null, pick: null, tab: 'usage' };

  // ---- numbers out of the answer ----
  // Metrics of «Data quality» as stored (not the shares worked out from them); they never show on «Usage».
  const QUALITY = LABELS.groups.quality.filter((m) => !LABELS.ratio[m]);
  const metricsOf = (d) => [...new Set(d.totals.map((t) => t.metric))]
    .filter((m) => !LABELS.hidden.includes(m) && !QUALITY.includes(m))
    .sort((a, b) => ((LABELS.order.indexOf(a) + 1) || 99) - ((LABELS.order.indexOf(b) + 1) || 99));
  const hasQuality = (d) => d.totals.some((t) => QUALITY.includes(t.metric));
  const zero = () => st.data.days60.map(() => 0);
  const seriesOf = (metric, city) => {
    const s = zero();
    for (const t of st.data.totals) {
      if (t.metric !== metric || (city !== 'all' && t.city !== city)) continue;
      t.series.forEach((n, i) => { s[i] += n; });
    }
    return s;
  };
  const N = () => st.data.days60.length;
  const sum = (s, from, to) => s.slice(from, to).reduce((a, b) => a + b, 0);
  // Columns: every city of the app, then any other city in the data, then "No city" only when `none` is true: when
  // what is on screen has a number for it (the card's period, the chart's period, the picked day).
  const citiesOf = (metric, none) => {
    const rows = st.data.totals.filter((t) => metric === undefined || t.metric === metric);
    const ids = [...new Set([...LABELS.cities, ...rows.map((t) => t.city).filter((c) => c && !LABELS.cities.includes(c))])];
    return none ? ids.concat('') : ids;
  };
  const noneIn = (metric) => sum(seriesOf(metric, ''), N() - st.period) > 0;
  const periodSums = (s) => [sum(s, N() - st.period), sum(s, N() - 2 * st.period, N() - st.period)];

  // ---- shares (Live share, failure rate): worked out in the page from the stored counts ----
  // A share with nothing under it (0 / 0) is null and shows as «—», never NaN.
  const share = (n, d) => (d ? n / d : null);
  const ratioOf = (metric) => LABELS.ratio[metric] || (metric === 'upstream_fail' ? LABELS.ratio.fail_rate : null);
  // `since`: days before the first day with that metric (all cities) are no data: 0 / 0, so —. None at all: all —.
  const firstDay = (metric) => { const i = seriesOf(metric, 'all').findIndex((v) => v > 0); return i < 0 ? N() : i; };
  const parts = (r, city) => {
    const from = r.since ? firstDay(r.since) : 0;
    const cut = (s) => s.map((v, i) => (i < from ? 0 : v));
    return [cut(seriesOf(r.num, city)), cut(r.den.map((m) => seriesOf(m, city)).reduce((a, s) => a.map((v, i) => v + s[i])))];
  };
  const dailyShare = (r, city) => { const [n, d] = parts(r, city); return n.map((v, i) => share(v, d[i])); };
  const periodShare = (r, city) => {
    const [n, d] = parts(r, city);
    const p = (from, to) => share(sum(n, from, to), sum(d, from, to));
    return [p(N() - st.period), p(N() - 2 * st.period, N() - st.period)];
  };
  const pct = (v, dec = 0) => (v === null ? '—' : (v * 100).toFixed(dec) + '%');
  const decOf = (r) => (r === LABELS.ratio.fail_rate ? 1 : 0);
  // The change of a share, in percentage points.
  const chipPts = (metric, now, before, words) => {
    if (now === null || before === null) return '<span class="chip flat" title="Not enough data to compare">—</span>';
    const d = Math.round((now - before) * 1000) / 10;
    const label = !d ? '= same' : (d > 0 ? '▲ ' : '▼ ') + Math.abs(d).toFixed(1) + ' pts'; // one decimal (Amarildo, 2026-12-05)
    const what = { good: 'better', warn: 'worse', flat: 'no change' }[tone(metric, d)];
    return '<span class="chip ' + tone(metric, d) + '" title="' + esc(pct(now, 1) + ' against ' + pct(before, 1) + ' (' + what + ')') + '">' + label +
      (words ? ' <span class="w">vs previous ' + st.period + ' days</span>' : '') + '</span>';
  };

  // A rise is good or a warning by metric; a fall is the opposite; an unknown metric is grey either way.
  const tone = (metric, d) => {
    if (!d) return 'flat';
    const up = LABELS.up[metric];
    if (!up || up === 'neutral') return 'flat';
    return d > 0 ? up : (up === 'good' ? 'warn' : 'good');
  };
  const chip = (metric, now, before, words) => {
    const d = now - before;
    const label = !d ? '= same' : (d > 0 ? '▲ ' : '▼ ') + (before ? Math.round(Math.abs(d) / before * 100) + '%' : 'new');
    const what = !d ? 'no change' : LABELS.up[metric] === 'neutral' ? 'neither good nor bad' : { good: 'better', warn: 'worse', flat: 'no change' }[tone(metric, d)];
    return '<span class="chip ' + tone(metric, d) + '" title="' + esc(fmt(now) + ' against ' + fmt(before) + ' (' + what + ')') + '">' + label +
      (words ? ' <span class="w">vs previous ' + st.period + ' days</span>' : '') + '</span>';
  };

  // ---- drawing ----
  // «1.4% of calls» next to Failed calls.
  const rateOf = (metric) => {
    if (metric !== 'upstream_fail') return '';
    return '<span class="rate">' + pct(periodShare(LABELS.ratio.fail_rate, st.city)[0], 1) + ' of calls</span>';
  };

  const sparkline = (metric) => {
    const s = seriesOf(metric, st.city).slice(-30);
    const max = Math.max(1, ...s);
    const pts = s.map((v, i) => (i * 300 / 29).toFixed(1) + ',' + (32 - v / max * 28).toFixed(1)).join(' ');
    return '<svg class="spark" viewBox="0 0 300 34" preserveAspectRatio="none" aria-hidden="true"><polyline class="' +
      (LABELS.up[metric] === 'warn' ? 'sw' : 'sg') + '" points="' + pts + '" vector-effect="non-scaling-stroke"/></svg>';
  };

  // The sparkline of a share: the days with no data are left out.
  const sparkShare = (metric) => {
    const s = dailyShare(LABELS.ratio[metric], st.city).slice(-30);
    const max = Math.max(0.01, ...s.filter((v) => v !== null));
    const pts = s.map((v, i) => (v === null ? null : (i * 300 / 29).toFixed(1) + ',' + (32 - v / max * 28).toFixed(1))).filter(Boolean).join(' ');
    return '<svg class="spark" viewBox="0 0 300 34" preserveAspectRatio="none" aria-hidden="true"><polyline class="sg" points="' + pts + '" vector-effect="non-scaling-stroke"/></svg>';
  };

  const shareCard = (metric) => {
    const r = LABELS.ratio[metric];
    const [now, before] = periodShare(r, st.city);
    const cities = st.city === 'all' ? LABELS.cities.map((c) => {
      const [a, b] = periodShare(r, c);
      return '<span><i class="dot c-' + (LABELS.cities.indexOf(c) + 1) + '"></i>' + name('city', c) + ' <b>' + pct(a) + '</b> ' + chipPts(metric, a, b) + '</span>';
    }).join('') : '';
    return '<button type="button" class="kpi" data-metric="' + esc(metric) + '" aria-pressed="' + (metric === st.metric) + '">' +
      '<span class="kh"><span>' + name('metric', metric) + '</span><span>last ' + st.period + ' days</span></span>' +
      '<span class="row"><span class="big">' + pct(now) + '</span>' + chipPts(metric, now, before, true) + '</span>' +
      (cities ? '<span class="cities">' + cities + '</span>' : '') + sparkShare(metric) +
      '<span class="meaning">' + esc(LABELS.meaning[metric]) + '</span></button>';
  };

  const card = (metric) => {
    if (LABELS.ratio[metric]) return shareCard(metric);
    const [now, before] = periodSums(seriesOf(metric, st.city));
    const cities = st.city === 'all' ? citiesOf(metric, noneIn(metric)).map((c) => {
      const [a, b] = periodSums(seriesOf(metric, c));
      return '<span><i class="dot c-' + (LABELS.cities.indexOf(c) + 1) + '"></i>' + name('city', c) + ' <b>' + fmt(a) + '</b> ' + chip(metric, a, b) + '</span>';
    }).join('') : '';
    const meaning = LABELS.meaning[metric];
    return '<button type="button" class="kpi" data-metric="' + esc(metric) + '" aria-pressed="' + (metric === st.metric) + '">' +
      '<span class="kh"><span>' + name('metric', metric) + '</span><span>last ' + st.period + ' days</span></span>' +
      '<span class="row"><span class="big">' + fmt(now) + '</span>' + chip(metric, now, before, true) + rateOf(metric) + '</span>' +
      (cities ? '<span class="cities">' + cities + '</span>' : '') + sparkline(metric) +
      (meaning ? '<span class="meaning">' + esc(meaning) + '</span>' : '') + '</button>';
  };

  // The big chart: the chosen metric, one bar per day of the period, stacked by city when the city is "All". It is
  // drawn at the width it has on screen, so its labels keep their size on a phone.
  const chart = () => {
    const box = $('chartbox');
    if (!box) return;
    if (ratioOf(st.metric)) return shareChart(box, ratioOf(st.metric));
    const W = Math.max(280, Math.round(box.clientWidth));
    const H = W < 600 ? 220 : 300;
    const L = 34, B = 26, T = 10;
    const n = st.period;
    const start = N() - n;
    const cols = st.city === 'all' ? citiesOf(st.metric, noneIn(st.metric)) : [st.city];
    const per = cols.map((c) => seriesOf(st.metric, c).slice(start));
    const totals = per[0].map((_, i) => per.reduce((a, s) => a + s[i], 0));
    const step = Math.max(1, Math.ceil(Math.max(4, ...totals) / 4));
    const max = step * 4;
    const y = (v) => H - B - v / max * (H - B - T);
    const bw = (W - L) / n;
    const gap = Math.min(6, bw * 0.2);
    let s = '';
    for (let g = 0; g <= max; g += step) s += '<line class="grid" x1="' + L + '" x2="' + W + '" y1="' + y(g) + '" y2="' + y(g) + '"/><text x="' + (L - 6) + '" y="' + (y(g) + 4) + '" text-anchor="end">' + fmt(g) + '</text>';
    const every = n <= 7 ? 1 : (W < 600 ? 7 : 5);
    for (let i = 0; i < n; i++) {
      const di = start + i;
      const x = L + i * bw;
      const day = st.data.days60[di];
      if (di === st.pick) s += '<rect class="selbg" x="' + x + '" y="0" width="' + bw + '" height="' + (H - B) + '"/>';
      let base = 0;
      per.forEach((ser, k) => {
        const v = ser[i];
        if (!v) return;
        const cls = 'bar c-' + (cols[k] === '' ? 0 : (LABELS.cities.indexOf(cols[k]) + 1)) + (di === N() - 1 ? ' partial' : '');
        s += '<rect class="' + cls + '" x="' + (x + gap / 2) + '" y="' + y(base + v) + '" width="' + (bw - gap) + '" height="' + (y(base) - y(base + v)) + '"/>';
        base += v;
      });
      if (!totals[i]) s += '<rect class="bar zero" x="' + (x + gap / 2) + '" y="' + (H - B - 1) + '" width="' + (bw - gap) + '" height="1"/>';
      if ((n - 1 - i) % every === 0) s += '<text x="' + (x + bw / 2) + '" y="' + (H - 8) + '" text-anchor="middle">' + (di === N() - 1 ? 'today' : esc(W < 600 ? tiny(day) : short(day))) + '</text>';
      s += '<rect class="hit" tabindex="0" role="button" data-pick="' + di + '" x="' + x + '" y="0" width="' + bw + '" height="' + (H - B) + '" aria-label="' +
        esc(long(day) + ': ' + fmt(totals[i]) + ' ' + (LABELS.metric[st.metric] ?? st.metric)) + '"><title>' + esc(short(day) + ': ' + fmt(totals[i])) + '</title></rect>';
    }
    box.innerHTML = '<svg class="chart" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">' + s + '</svg>';
  };

  // A share per day (Live share, failure rate): one bar per day for the chosen city, or all cities together.
  const shareChart = (box, r) => {
    const W = Math.max(280, Math.round(box.clientWidth));
    const H = W < 600 ? 220 : 300;
    const L = 40, B = 26, T = 10;
    const n = st.period;
    const start = N() - n;
    const s = dailyShare(r, st.city).slice(start);
    const dec = decOf(r);
    // Four grid steps of whole percents: 0-100% for the live share, from 0-4% up for the failure rate.
    const top = r.top || 4 * Math.max(1, Math.ceil(Math.max(0, ...s.filter((v) => v !== null)) * 100 / 4)) / 100;
    const y = (v) => H - B - v / top * (H - B - T);
    const bw = (W - L) / n;
    const gap = Math.min(6, bw * 0.2);
    const cls = 'bar c-' + (st.city === 'all' ? 1 : LABELS.cities.indexOf(st.city) + 1);
    let out = '';
    for (let g = 0; g <= 4; g++) out += '<line class="grid" x1="' + L + '" x2="' + W + '" y1="' + y(top * g / 4) + '" y2="' + y(top * g / 4) + '"/><text x="' + (L - 6) + '" y="' + (y(top * g / 4) + 4) + '" text-anchor="end">' + pct(top * g / 4) + '</text>';
    const every = n <= 7 ? 1 : (W < 600 ? 7 : 5);
    for (let i = 0; i < n; i++) {
      const di = start + i;
      const x = L + i * bw;
      const day = st.data.days60[di];
      if (di === st.pick) out += '<rect class="selbg" x="' + x + '" y="0" width="' + bw + '" height="' + (H - B) + '"/>';
      const v = s[i];
      if (v) out += '<rect class="' + cls + (di === N() - 1 ? ' partial' : '') + '" x="' + (x + gap / 2) + '" y="' + y(v) + '" width="' + (bw - gap) + '" height="' + (y(0) - y(v)) + '"/>';
      else out += '<rect class="bar zero" x="' + (x + gap / 2) + '" y="' + (H - B - 1) + '" width="' + (bw - gap) + '" height="1"/>';
      if ((n - 1 - i) % every === 0) out += '<text x="' + (x + bw / 2) + '" y="' + (H - 8) + '" text-anchor="middle">' + (di === N() - 1 ? 'today' : esc(W < 600 ? tiny(day) : short(day))) + '</text>';
      out += '<rect class="hit" tabindex="0" role="button" data-pick="' + di + '" x="' + x + '" y="0" width="' + bw + '" height="' + (H - B) + '" aria-label="' +
        esc(long(day) + ': ' + pct(v, dec)) + '"><title>' + esc(short(day) + ': ' + pct(v, dec)) + '</title></rect>';
    }
    box.innerHTML = '<svg class="chart" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">' + out + '</svg>';
  };

  // The day you picked: every metric by city that day, the same weekday a week before, the busiest day of the period.
  const detail = (metrics, shares = []) => {
    const i = st.pick;
    const day = st.data.days60[i];
    const cell = (m, c) => st.data.totals.filter((t) => t.metric === m && t.city === c).reduce((a, t) => a + t.series[i], 0);
    const cols = st.city === 'all' ? citiesOf(undefined, metrics.some((m) => cell(m, '') > 0)) : [st.city];
    const head = '<tr><th></th>' + cols.map((c) => '<th class="n">' + name('city', c) + '</th>').join('') + (cols.length > 1 ? '<th class="n">All</th>' : '') + '</tr>';
    const rows = metrics.map((m) => {
      const v = cols.map((c) => cell(m, c));
      return '<tr><th scope="row">' + name('metric', m) + '</th>' + v.map((n) => '<td class="n">' + fmt(n) + '</td>').join('') +
        (cols.length > 1 ? '<td class="n"><b>' + fmt(v.reduce((a, b) => a + b, 0)) + '</b></td>' : '') + '</tr>';
    }).join('');
    const shareRows = shares.map((m) => {
      const v = cols.map((c) => dailyShare(LABELS.ratio[m], c)[i]);
      return '<tr class="sh"><th scope="row">' + name('metric', m) + '</th>' + v.map((x) => '<td class="n">' + pct(x) + '</td>').join('') +
        (cols.length > 1 ? '<td class="n"><b>' + pct(dailyShare(LABELS.ratio[m], 'all')[i]) + '</b></td>' : '') + '</tr>';
    }).join('');
    const r = ratioOf(st.metric);
    const mName = esc(LABELS.metric[r ? (st.metric === 'upstream_fail' ? 'fail_rate' : st.metric) : st.metric] ?? st.metric);
    const top = '<h3>' + esc(long(day)) + '</h3><p class="meaning">' + (i === N() - 1 ? 'Today, so far' : 'The day you picked') + '</p>' +
      '<table class="dt">' + head + shareRows + rows + '</table>';
    if (r) {
      const s = dailyShare(r, st.city);
      const m = st.metric === 'upstream_fail' ? 'fail_rate' : st.metric;
      const dec = decOf(r);
      const week = i >= 7 ? '<p class="cmp">' + mName + ' vs the same weekday a week before: <b>' + pct(s[i], 1) + '</b> vs ' + pct(s[i - 7], 1) + ' ' + chipPts(m, s[i], s[i - 7]) + '</p>' : '';
      // The worst day: lowest live share, highest failure rate.
      const worse = (a, b) => (LABELS.up[m] === 'good' ? a < b : a > b);
      let w = null;
      // Today is not over, so it is left out (Amarildo, 2026-12-05).
      for (let k = N() - st.period; k < N() - 1; k++) if (s[k] !== null && (w === null || worse(s[k], s[w]))) w = k;
      return top + week + (w === null ? '' : '<p class="cmp">' + (LABELS.up[m] === 'good' ? 'Lowest ' : 'Highest ') + mName.toLowerCase() + ' in the last ' + st.period + ' days: <b>' + esc(short(st.data.days60[w])) + ' · ' + pct(s[w], dec) + '</b></p>');
    }
    const s = seriesOf(st.metric, st.city);
    const week = i >= 7 ? '<p class="cmp">' + mName + ' vs the same weekday a week before: <b>' + fmt(s[i]) + '</b> vs ' + fmt(s[i - 7]) + ' ' + chip(st.metric, s[i], s[i - 7]) + '</p>' : '';
    let best = N() - st.period;
    for (let k = best; k < N(); k++) if (s[k] > s[best]) best = k;
    return top + week +
      '<p class="cmp">Busiest day for ' + mName.toLowerCase() + ' in the last ' + st.period + ' days: <b>' + esc(short(st.data.days60[best])) + ' · ' + fmt(s[best]) + '</b></p>';
  };

  const table = (head, rows) => '<table><thead><tr>' + head.map((h, i) => '<th' + (i >= 2 ? ' class="n"' : '') + '>' + h + '</th>').join('') +
    '</tr></thead><tbody>' + (rows.join('') || '<tr><td colspan="' + head.length + '">No data yet</td></tr>') + '</tbody></table>';
  const raw = (d, keep) => '<details class="panel"><summary>Raw numbers</summary>' +
    '<h3>Totals</h3>' +
    table(['Metric', 'City', 'Today', '7 d', '30 d', 'All'],
      d.totals.filter((t) => keep(t.metric)).map((t) => '<tr><td>' + name('metric', t.metric) + '</td><td>' + name('city', t.city) + '</td>' +
        [t.today, t.d7, t.d30, t.all].map((n) => '<td class="n">' + n + '</td>').join('') + '</tr>')) +
    '<h3>Per day (30 d)</h3>' +
    table(['Day', 'Metric', 'City', 'Count'],
      d.days.filter((r) => keep(r.metric)).map((r) => '<tr><td>' + esc(r.day) + '</td><td>' + name('metric', r.metric) + '</td><td>' + name('city', r.city) + '</td><td class="n">' + r.n + '</td></tr>')) +
    '</details>';

  const seg = (id, label, options, value) => '<div class="seg" role="group" aria-label="' + label + '">' + options.map(([v, text]) =>
    '<button type="button" data-' + id + '="' + esc(v) + '" aria-pressed="' + (String(v) === String(value)) + '">' + esc(text) + '</button>').join('') + '</div>';

  // One tab: cards, the chart of the chosen card and the picked day. `metrics`: the cards; `stored`: the stored metrics
  // in the day table and the raw tables; `shares`: share rows on top of the day table.
  const view = (d, metrics, stored, shares, keep = (m) => stored.includes(m) || (!shares.length && !QUALITY.includes(m))) => {
    if (!metrics.includes(st.metric)) st.metric = metrics[0];
    if (st.pick === null || st.pick < N() - st.period) st.pick = N() - 1;
    const cityOpts = [['all', 'All'], ...LABELS.cities.map((c) => [c, LABELS.city[c]])];
    const r = ratioOf(st.metric);
    const title = r ? name('metric', st.metric === 'upstream_fail' ? 'fail_rate' : st.metric) : name('metric', st.metric);
    const legend = r
      ? '<span><i class="dot c-' + (st.city === 'all' ? 1 : LABELS.cities.indexOf(st.city) + 1) + '"></i>' + (st.city === 'all' ? 'All cities together' : name('city', st.city)) + '</span>'
      : (st.city === 'all' ? citiesOf(st.metric, noneIn(st.metric)) : [st.city]).map((c) => '<span><i class="dot c-' + (c === '' ? 0 : LABELS.cities.indexOf(c) + 1) + '"></i>' + name('city', c) + '</span>').join('');
    return '<div class="controls">' + seg('period', 'Period', [[7, '7 days'], [30, '30 days']], st.period) + seg('city', 'City', cityOpts, st.city) +
      '<span class="hint">Click a card to chart it · click a day for its details</span></div>' +
      '<div class="kpis">' + metrics.map(card).join('') + '</div>' +
      '<div class="main"><section class="panel"><h3>' + title + ' per day · last ' + st.period + ' days' + (st.city === 'all' ? '' : ' · ' + name('city', st.city)) + '</h3>' +
      '<div class="legend">' + legend + '<span>pale bar = today so far</span></div><div id="chartbox"></div></section>' +
      '<aside class="panel detail" aria-live="polite">' + detail(stored, shares) + '</aside></div>' + raw(d, keep);
  };

  // TEL-467: «Came back» shows once active_week or returned_week is in the answer; returned_week itself has no card.
  const usage = (d) => {
    const metrics = metricsOf(d);
    if (!metrics.length) return '<p>No data yet</p>' + raw(d, (m) => !QUALITY.includes(m));
    const shares = LABELS.groups.usageShares.filter((m) => [LABELS.ratio[m].num, ...LABELS.ratio[m].den].some((x) => metrics.includes(x)));
    const order = (a, b) => ((LABELS.order.indexOf(a) + 1) || 99) - ((LABELS.order.indexOf(b) + 1) || 99);
    const cards = [...metrics.filter((m) => !LABELS.cardless.includes(m)), ...shares].sort(order);
    return view(d, cards, metrics, shares, (m) => !QUALITY.includes(m)); // raw tables as before: every Usage metric
  };

  // «Data quality» (TEL-396): what the worker got from citybus.gr. Counted only on a cache miss.
  const quality = (d) => {
    if (!hasQuality(d)) return '<p>No data quality numbers yet. The worker counts them from TEL-396 on.</p>';
    const shares = LABELS.groups.quality.filter((m) => LABELS.ratio[m]);
    return view(d, LABELS.groups.quality, QUALITY, shares);
  };

  // One entry per tab.
  const TABS = [{ id: 'usage', label: 'Usage', render: usage }, { id: 'quality', label: 'Data quality', render: quality }];

  const show = () => {
    const out = $('out');
    const demo = !!(st.data && st.data.demo);
    document.body.classList.toggle('is-demo', demo);
    $('f').hidden = demo;
    $('demolink').hidden = demo || !!st.data;
    if (!st.data) { out.innerHTML = ''; return; }
    const current = TABS.find((x) => x.id === st.tab);
    out.innerHTML = (demo ? '<div class="banner" role="status"><b>DEMO · made-up numbers.</b> Nothing on this page is real and nothing was asked from the server. <button type="button" class="ghost" id="exitdemo">Exit demo</button></div>' : '') +
      '<nav role="tablist" aria-label="Stats">' + TABS.map((x) =>
        '<button type="button" role="tab" id="tab-' + x.id + '" data-tab="' + x.id + '" aria-controls="panel" aria-selected="' + (x.id === st.tab) + '">' + esc(x.label) + '</button>').join('') +
      '</nav><div role="tabpanel" id="panel" aria-labelledby="tab-' + current.id + '">' + current.render(st.data) + '</div>';
    chart();
  };

  // Switching between demo and real always starts from an empty page.
  const setData = (d) => { st.data = d; st.metric = null; st.pick = null; show(); };
  const route = () => {
    $('err').textContent = '';
    try {
      if (location.hash === '#demo') setData(makeDemo(athensToday(), LABELS));
      else if (st.data && st.data.demo) setData(null);
    } catch (ex) {
      setData(null);
      $('err').textContent = 'The demo could not open: ' + ex.message;
    }
  };

  const keep = (fn) => {
    const el = document.activeElement;
    const sel = el && el.dataset ? Object.entries(el.dataset)[0] : null;
    fn();
    show();
    if (sel) { const again = document.querySelector('[data-' + sel[0] + '="' + sel[1] + '"]'); if (again) again.focus(); }
  };
  const act = (t) => {
    if (t.dataset.tab) return keep(() => { st.tab = t.dataset.tab; });
    if (t.dataset.period) return keep(() => { st.period = Number(t.dataset.period); });
    if (t.dataset.city) return keep(() => { st.city = t.dataset.city; });
    if (t.dataset.metric) return keep(() => { st.metric = t.dataset.metric; });
    if (t.dataset.pick) return keep(() => { st.pick = Number(t.dataset.pick); });
    if (t.id === 'exitdemo') { history.replaceState(null, '', location.pathname); setData(null); $('t').focus(); }
  };
  $('out').addEventListener('click', (e) => {
    const t = e.target.closest('[data-tab],[data-period],[data-city],[data-metric],[data-pick],#exitdemo');
    if (t) act(t);
  });
  $('out').addEventListener('keydown', (e) => {
    const t = e.target.closest('[data-pick]');
    if (t && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); act(t); }
  });
  let resize = 0;
  addEventListener('resize', () => { clearTimeout(resize); resize = setTimeout(chart, 150); });
  addEventListener('hashchange', route);

  // Show / Hide what was typed in the token field. A native button, so Tab, Enter and Space work; aria-pressed says the
  // state to a screen reader. The field starts hidden and goes back to hidden after a good login.
  const tokenShown = (on) => {
    $('t').type = on ? 'text' : 'password';
    $('show').textContent = on ? 'Hide' : 'Show';
    $('show').setAttribute('aria-pressed', String(on));
  };
  $('show').addEventListener('click', () => tokenShown($('t').type === 'password'));

  $('f').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = $('err');
    err.textContent = '';
    // TEL-430: a clear line for each way this can fail (loginError above). The token is only in the header.
    let res;
    try {
      res = await fetch('/api/admin/counts', { headers: { Authorization: 'Bearer ' + $('t').value }, cache: 'no-store' });
    } catch {
      setData(null);
      err.textContent = loginError(0, null);
      return;
    }
    let d = null;
    try { d = await res.json(); } catch { d = null; }
    if (!res.ok || !d || typeof d !== 'object' || d.error) {
      setData(null);
      err.textContent = loginError(res.status, d);
      return;
    }
    tokenShown(false);
    delete d.demo;
    try { setData(d); } catch { setData(null); err.textContent = loginError(res.status, null); }
  });

  route();
}

// The tab icon and the logo: three white bars on the blue of the page.
const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 36 36"><rect width="36" height="36" rx="9" fill="#2f6fde"/>' +
  '<rect x="8" y="19" width="5" height="9" rx="1.5" fill="#fff"/><rect x="15.5" y="13" width="5" height="15" rx="1.5" fill="#fff"/>' +
  '<rect x="23" y="8" width="5" height="20" rx="1.5" fill="#fff" opacity=".75"/></svg>';
const FAVICON = 'data:image/svg+xml,' + encodeURIComponent(ICON);

export const STATS_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Telematica stats</title>
<link rel="icon" type="image/svg+xml" href="${FAVICON}">
<style>
  :root {
    color-scheme: light dark; font: 15px/1.45 system-ui, -apple-system, "Segoe UI", sans-serif;
    --bg: #f4f5f8; --card: #fff; --fg: #17181c; --muted: #6b6e78; --line: #e2e4ea; --soft: #eef0f5;
    --c1: #2f6fde; --c2: #12a594; --c0: #9a9daa; --good: #1a7f37; --good-bg: #e3f4e8; --warn: #c2410c; --warn-bg: #fdeadf;
    --flat: #6b6e78; --flat-bg: #eceef2; --demo: #b45309; --demo-bg: #fff4d6; --sel: #17181c; --err: #c33;
    --btn: #2f6fde; --btn-fg: #fff;
  }
  @media (prefers-color-scheme: dark) {
    :root { --bg: #0b0c0f; --card: #17181d; --fg: #f1f2f6; --muted: #9a9daa; --line: #2b2d35; --soft: #20222a;
      --c1: #6fa1ff; --c2: #3fd1bd; --c0: #6b6e78; --good: #4ade80; --good-bg: #12301d; --warn: #fb923c; --warn-bg: #3a2012;
      --flat: #9a9daa; --flat-bg: #24262e; --demo: #fbbf24; --demo-bg: #3a2c0a; --sel: #f1f2f6; --err: #ff6b6b;
      --btn: #6fa1ff; --btn-fg: #000; }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--fg); }
  .wrap { max-width: 1240px; margin: 0 auto; padding: 20px 24px 40px; }
  header { display: flex; align-items: center; gap: 12px; flex-wrap: wrap; }
  header h1 { font-size: 22px; margin: 0; }
  .logo { width: 36px; height: 36px; flex: none; display: block; }
  .pill { display: none; font-size: 12px; font-weight: 700; letter-spacing: .06em; padding: 3px 9px; border-radius: 99px; background: var(--demo-bg); color: var(--demo); border: 1px solid var(--demo); }
  .is-demo .pill { display: inline-block; }
  .sub { color: var(--muted); font-size: 13px; margin-left: auto; }
  form { display: flex; gap: 8px; margin: 18px 0 6px; max-width: 640px; }
  form[hidden] { display: none; }
  input { flex: 1; min-width: 0; font: inherit; padding: 8px 10px; color: var(--fg); background: var(--card); border: 1px solid var(--line); border-radius: 8px; }
  form button { font: inherit; padding: 8px 14px; color: var(--btn-fg); background: var(--btn); border: 0; border-radius: 8px; cursor: pointer; }
  form button.ghost, button.ghost { font: inherit; padding: 6px 12px; color: var(--fg); background: var(--card); border: 1px solid var(--line); border-radius: 8px; cursor: pointer; min-width: 4.5em; }
  #demolink { font-size: 13px; color: var(--muted); margin: 6px 0; }
  #demolink a { color: inherit; }
  #err { color: var(--err); }
  .banner { margin: 14px 0 4px; padding: 10px 14px; border-radius: 10px; background: var(--demo-bg); border: 1px dashed var(--demo); display: flex; gap: 12px; align-items: center; flex-wrap: wrap; }
  .banner b { color: var(--demo); }
  .banner button { margin-left: auto; }
  [role=tablist] { display: flex; gap: 4px; border-bottom: 1px solid var(--line); margin: 14px 0 0; }
  [role=tab] { font: inherit; border: 0; background: none; color: var(--muted); padding: 8px 12px; border-bottom: 2px solid transparent; cursor: pointer; }
  [role=tab][aria-selected=true] { color: var(--fg); border-bottom-color: var(--c1); font-weight: 600; }
  .controls { display: flex; gap: 12px; flex-wrap: wrap; align-items: center; margin: 16px 0; }
  .seg { display: inline-flex; background: var(--soft); border-radius: 10px; padding: 3px; }
  .seg button { font: inherit; border: 0; background: none; color: var(--muted); padding: 6px 14px; border-radius: 8px; cursor: pointer; }
  .seg button[aria-pressed=true] { background: var(--card); color: var(--fg); font-weight: 600; box-shadow: 0 1px 2px #0002; }
  .hint { color: var(--muted); font-size: 13px; }
  .kpis { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 14px; }
  .kpi { display: flex; flex-direction: column; justify-content: flex-start; background: var(--card); border-radius: 14px; padding: 16px 18px 12px; border: 2px solid transparent; cursor: pointer; text-align: left; font: inherit; color: inherit; }
  .kpi[aria-pressed=true] { border-color: var(--sel); }
  .kh { font-size: 14px; font-weight: 600; color: var(--muted); display: flex; justify-content: space-between; }
  .row { display: flex; align-items: baseline; gap: 10px; margin: 2px 0 4px; flex-wrap: wrap; }
  .big { font-size: 44px; font-weight: 700; line-height: 1.05; font-variant-numeric: tabular-nums; }
  .chip { font-size: 13px; font-weight: 600; padding: 2px 8px; border-radius: 99px; white-space: nowrap; }
  .chip .w { font-weight: 400; }
  .chip.good { color: var(--good); background: var(--good-bg); }
  .chip.warn { color: var(--warn); background: var(--warn-bg); }
  .chip.flat { color: var(--flat); background: var(--flat-bg); }
  .cities { font-size: 13px; color: var(--muted); display: flex; gap: 6px 14px; flex-wrap: wrap; }
  .cities b { color: var(--fg); font-variant-numeric: tabular-nums; }
  .dot { display: inline-block; width: 8px; height: 8px; border-radius: 2px; margin-right: 4px; vertical-align: 1px; }
  .c-0 { background: var(--c0); fill: var(--c0); } .c-1 { background: var(--c1); fill: var(--c1); } .c-2 { background: var(--c2); fill: var(--c2); }
  .spark { display: block; width: 100%; height: 34px; margin-top: 8px; }
  .spark polyline { fill: none; stroke-width: 2; }
  .spark .sg { stroke: var(--c1); } .spark .sw { stroke: var(--warn); }
  .rate { font-size: 13px; color: var(--muted); white-space: nowrap; }
  .dt tr.sh td, .dt tr.sh th { border-bottom: 1px solid var(--line); }
  .meaning { display: block; font-size: 12px; color: var(--muted); margin: 6px 0 0; }
  .main { display: grid; grid-template-columns: minmax(0, 1fr) 330px; gap: 14px; margin-top: 14px; }
  .panel { background: var(--card); border-radius: 14px; padding: 16px 18px; }
  .panel h3 { margin: 0 0 2px; font-size: 16px; }
  .legend { display: flex; gap: 14px; flex-wrap: wrap; font-size: 13px; color: var(--muted); margin: 4px 0 8px; }
  #chartbox { width: 100%; }
  svg.chart { display: block; }
  .chart text { fill: var(--muted); font-size: 11px; }
  .chart .grid { stroke: var(--line); }
  .chart .bar.zero { fill: var(--line); }
  .chart .partial { opacity: .45; }
  .chart .selbg { fill: var(--soft); }
  .chart .hit { fill: transparent; cursor: pointer; }
  .chart .hit:focus { outline: none; }
  .chart .hit:focus-visible { stroke: var(--c1); stroke-width: 2; stroke-dasharray: 4 3; }
  .dt { width: 100%; border-collapse: collapse; margin: 10px 0; font-variant-numeric: tabular-nums; }
  .dt th, .dt td { padding: 4px 0 4px 10px; text-align: left; font-weight: 400; }
  .dt th[scope=row] { color: var(--muted); padding-left: 0; }
  .dt tr:first-child th { font-size: 12px; color: var(--muted); }
  .dt .n { text-align: right; }
  .cmp { font-size: 13px; color: var(--muted); border-top: 1px solid var(--line); padding-top: 10px; margin: 10px 0 0; }
  details.panel { margin-top: 18px; }
  summary { cursor: pointer; font-weight: 600; }
  details table { border-collapse: collapse; width: 100%; margin: 8px 0 24px; font-size: 14px; }
  details th, details td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--line); }
  details td.n, details th.n { text-align: right; font-variant-numeric: tabular-nums; }
  button:focus-visible, a:focus-visible, summary:focus-visible, input:focus-visible { outline: 2px solid var(--c1); outline-offset: 2px; }
  @media (max-width: 900px) {
    .wrap { padding: 14px 16px 32px; }
    .main { grid-template-columns: minmax(0, 1fr); }
    .kpis { grid-template-columns: minmax(0, 1fr); }
    .big { font-size: 36px; }
    .sub { margin-left: 0; width: 100%; }
  }
</style>
</head>
<body>
<div class="wrap">
<header>
  <span class="logo" aria-hidden="true">${ICON}</span>
  <h1>Telematica stats</h1>
  <span class="pill">DEMO</span>
  <span class="sub">Anonymous daily totals (Athens time). No IP, device id or user data.</span>
</header>
<form id="f"><input id="t" type="password" autocomplete="current-password" placeholder="STATS_TOKEN" aria-label="STATS_TOKEN" required><button type="button" id="show" class="ghost" aria-controls="t" aria-pressed="false">Show</button><button>Open</button></form>
<p id="demolink"><a href="#demo">See a demo with made-up numbers</a></p>
<p id="err" role="alert"></p>
<div id="out"></div>
</div>
<script>
var __name = (f) => f;
(${page.toString()})(${JSON.stringify(LABELS)}, ${makeDemo.toString()}, ${loginError.toString()});
</script>
</body>
</html>
`;
