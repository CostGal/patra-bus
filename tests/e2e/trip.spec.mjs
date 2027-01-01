// The trip view wired into the app (TEL-294): a place in the search opens #/trip, plan() in js/app.js finds the start.
// Rule 6 (CLAUDE.md): the start (your location) is never in the URL or in storage; it goes only to OSRM at 5 decimals.
// The mocks block OSRM, so walks fall back to the on-device estimate; the requests themselves are still seen here.
import { readFileSync } from 'node:fs';
import { test, expect } from './mock.mjs';
import { buildIndex } from '../../web/js/data.js';
import { boardAt, dataAt, msOf } from '../../web/js/timetable.js';

const START = /38\.2466|21\.7346/; // the test position below, and the demo start (Πλ. Γεωργίου)
const PLACE = { name: 'Δοκιμή', subtitle: '', lat: 38.289, lng: 21.785, city: 'patras' };

// Adds to the stored state before any page script runs (after SKIP_SETUP, which marks the setup as done).
const seed = (page, patch) => page.addInitScript((p) => {
  const k = 'patra-bus:v2';
  const b = JSON.parse(localStorage.getItem(k) || 'null') || { v: 3, favorites: [], recents: { stop: [], place: [] }, settings: {} };
  if (p.place) b.recents = { ...b.recents, place: [p.place] };
  if (p.settings) b.settings = { ...b.settings, ...p.settings };
  localStorage.setItem(k, JSON.stringify(b));
}, patch);

// Every URL the page asks for that carries the start's longitude.
const watchStart = (page) => {
  const asked = [];
  page.on('request', (r) => { if (/21\.7346/.test(r.url())) asked.push(r.url()); });
  return asked;
};
const chips = (page) => page.locator('.tripv .tripv-card-head'); // one per option card (TEL-176)

test.describe('trip, with location', () => {
  test.use({ permissions: ['geolocation'], geolocation: { latitude: 38.2466123, longitude: 21.7346123 } });

  test('a stop: the trip shows 1 to 3 options; the start is in no URL, only OSRM gets it', async ({ page }) => {
    const asked = watchStart(page);
    await page.goto('/?demo#/trip?stop=1011');
    // TEL-329: the plan runs on the device, so under a full parallel run it can take longer than the default 7 s.
    // Wait for it to finish (the grey skeleton rows go) before counting the options.
    await expect(page.locator('.tripv')).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('.tripv-skel')).toHaveCount(0, { timeout: 15_000 });
    await expect(chips(page).first()).toBeVisible();
    const n = await chips(page).count();
    expect(n).toBeGreaterThanOrEqual(1);
    expect(n).toBeLessThanOrEqual(3);
    expect(page.url()).not.toMatch(START);
    expect(asked.length).toBeLessThanOrEqual(6);
    for (const u of asked) {
      expect(new URL(u).hostname).toBe('routing.openstreetmap.de');
      expect(u).toMatch(/21\.73461,38\.24661/); // 5 decimals, never the raw fix
    }
    // nothing stored has the start
    const values = await page.evaluate(() => Object.keys(localStorage).map((k) => localStorage.getItem(k)));
    for (const v of values) expect(v).not.toMatch(/38\.2466/);
    // back leads to the stop
    await page.locator('.tripv-head button[aria-label="Πίσω"]').click();
    await expect(page).toHaveURL(/#\/stop\/1011$/);
  });

  test('«Λιγότερο περπάτημα» goes on with a tap and stays on the next time (TEL-174)', async ({ page }) => {
    await page.goto('/?demo#/trip?stop=1011');
    const less = page.locator('.tripv-less');
    await expect(less).toHaveAttribute('aria-pressed', 'false', { timeout: 15_000 });
    await less.click();
    await expect(less).toHaveAttribute('aria-pressed', 'true');
    await expect(chips(page).first()).toBeVisible();
    await page.reload();
    await expect(less).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
  });

  test('⇅ turns the trip round: from the stop to you, the start in no URL, and back again (TEL-506)', async ({ page }) => {
    const asked = watchStart(page);
    await page.goto('/?demo#/trip?stop=1011');
    const swap = page.getByRole('button', { name: 'Αλλαγή κατεύθυνσης' });
    await expect(chips(page).first()).toBeVisible({ timeout: 15_000 });
    const first = page.locator('.tripv-step').first();
    const there = await first.textContent();
    await swap.click();
    await expect(page.locator('.tripv-back')).toContainText('Προς: τη θέση σου');
    await expect(chips(page).first()).toBeVisible({ timeout: 15_000 });
    await expect(first).not.toHaveText(there);
    await expect(page.locator('.tripv-steps')).toContainText('ως τη θέση σου');
    await expect(page.locator('.tripv-go')).toHaveCount(0); // you are not at the start: no step by step
    expect(page.url()).not.toMatch(START);
    for (const u of asked) expect(new URL(u).hostname).toBe('routing.openstreetmap.de');
    await swap.click();
    await expect(page.locator('.tripv-back')).toBeHidden();
    await expect(page.locator('.tripv-go')).toBeVisible({ timeout: 15_000 });
  });

  test('⇅ on a small phone: a long name gives way, the end and the three pills stay in sight (TEL-506)', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto(`/?demo#/trip?lat=38.28800&lng=21.78800&name=${encodeURIComponent('Πανεπιστημιακό Γενικό Νοσοκομείο Πατρών Παναγία η Βοήθεια')}`);
    await expect(chips(page).first()).toBeVisible({ timeout: 15_000 });
    // Arial's widths are close to a phone's font; CI's own system-ui is DejaVu Sans, wider than any phone's, and there the third pill wraps
    await page.addStyleTag({ content: ':root { --font: Arial, "Liberation Sans", sans-serif !important; }' });
    await page.locator('.tripv-swap').click();
    const to = page.locator('.tripv-back-to');
    await expect(to).toHaveText('· Προς: τη θέση σου');
    const box = await to.boundingBox();
    expect(box.x + box.width).toBeLessThanOrEqual(320);
    await expect(chips(page).first()).toBeVisible({ timeout: 15_000 });
    const tops = await page.locator('.tripv-pill:visible').evaluateAll((els) => els.map((e) => e.offsetTop)); // not the drawn box: the pressed one is still springing back
    expect(tops).toHaveLength(3);
    expect(new Set(tops).size).toBe(1);
  });

  test('a chosen time (TEL-174): the panel, clocks instead of minutes, no live request; «Τώρα» goes back', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-28T08:00:00+02:00'));
    await page.goto('/?demo#/trip?stop=1011');
    const btn = page.locator('.tripv-whenbtn');
    await expect(btn).toHaveText('Τώρα', { timeout: 15_000 });
    await btn.click();
    const mode = (name) => page.locator('.tripv-when').getByRole('radio', { name, exact: true });
    await mode('Φτάσε ως').click();
    await expect(page.locator('.tripv-title')).toHaveText('Πότε θες να φτάσεις;');
    const hour = page.getByRole('spinbutton', { name: 'Ώρα' });
    await hour.focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await expect(hour).toHaveAttribute('aria-valuenow', '10');
    await page.locator('.wh-go').click();
    await expect(btn).toHaveText(/^Φτάσε ως 10:/);
    await expect(page.locator('.tripv-day')).toHaveText('Δευτέρα 28/12 · Εορταστικά δρομολόγια');
    await expect(page.locator('.tripv-card.is-open .tripv-count')).toHaveText(/^~?(09|10):\d\d$/);
    await expect(page.locator('.tripv-go')).toHaveCount(0);
    expect(page.url()).toMatch(/#\/trip\?stop=1011$/);
    // a time that has passed cannot be picked
    await btn.click();
    await mode('Φύγε στις').click();
    await hour.focus();
    for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowUp');
    await expect(page.locator('.wh-go')).toHaveText('Αυτή η ώρα έχει περάσει');
    await mode('Τώρα').click();
    await expect(btn).toHaveText('Τώρα');
    await expect(page.locator('.tripv-go')).toBeVisible();
  });

  test('no bus soon (TEL-508): the next one, and one tap plans for its time; none today; next to a walk', async ({ page }) => {
    await page.clock.setFixedTime(new Date('2026-12-28T10:00:00+02:00'));
    await page.goto('/?demo=nobus#/trip?stop=1011');
    const next = page.locator('.tripv-next');
    await expect(next).toContainText('Δεν έχει λεωφορείο τώρα', { timeout: 15_000 });
    await expect(next).toContainText('16:14');
    await expect(next).toContainText('από «Ερμού» · φτάνεις περίπου 16:41');
    await expect(page.locator('.tripv-title')).toHaveText('Επόμενο στις 16:14');
    await expect(chips(page)).toHaveCount(0); // no card without a time
    await next.getByRole('button', { name: 'Δες αυτή τη διαδρομή' }).click();
    await expect(page.locator('.tripv-whenbtn')).toHaveText('Φύγε στις 15:40');
    await expect(page.locator('.tripv-card.is-open .tripv-count')).toHaveText(/^~?1[56]:\d\d$/, { timeout: 15_000 });
    await expect(next).toHaveCount(0);

    await page.goto('/?demo=nobus-last#/trip?stop=1011');
    await expect(page.locator('.tripv-state')).toContainText('Δεν έχει άλλο λεωφορείο σήμερα', { timeout: 15_000 });
    await page.locator('.tripv-state button').click();
    await expect(page.locator('.tripv-when')).toBeVisible();

    await page.goto('/?demo=nobus-walk#/trip?stop=1011');
    await expect(page.locator('.tripv-title')).toHaveText(/^Με τα πόδια/, { timeout: 15_000 });
    await expect(chips(page)).toHaveCount(1);
    await expect(next.getByRole('button')).toBeInViewport({ ratio: 1 }); // whole at mid
  });

  test('a real trip on 25/12 (TEL-511): the timetable reaches the plan, the next bus comes from it and one tap plans for it', async ({ page }) => {
    await page.context().setGeolocation({ latitude: 38.25381, longitude: 21.74179 });
    await page.clock.setFixedTime(new Date('2026-12-25T16:00:00+02:00'));
    await page.route(/\/api\/patra\/live\//, (r) => r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ fetchedAt: Date.parse('2026-12-25T16:00:00+02:00'), vehicles: [] }) }));
    await page.goto(`/#/trip?lat=38.26745&lng=21.75787&name=${encodeURIComponent('Πανεπιστημίου 226')}`);
    await expect(page.locator('.tripv')).toContainText('Δεν έχει λεωφορείο τώρα', { timeout: 15_000 });
    await expect(page.locator('.tripv')).toContainText(/601\s*~22:1\d/);
    await page.locator('.tripv').getByRole('button', { name: /Δες/ }).first().click();
    await expect(page.locator('.tripv-whenbtn')).toHaveText(/^Φύγε στις 21:4\d/);
    await expect(page.locator('.tripv-card.is-open .tripv-count')).toHaveText(/^~?22:1\d$/);
  });

  test('the last bus back (TEL-512): only in the evening, only with the switch, and whole at mid', async ({ page }) => {
    const open = async (iso, dev) => {
      await page.clock.setFixedTime(new Date(iso));
      await page.route(/\/api\/patra\/live\//, (r) => r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ fetchedAt: Date.parse(iso), vehicles: [] }) }));
      await page.goto(`/${dev ? '?dev' : ''}#/trip?lat=38.29530&lng=21.79560&name=${encodeURIComponent('Νοσοκομείο')}`);
      await expect(chips(page).first()).toBeVisible({ timeout: 15_000 });
      await expect(page.locator('.tripv-go')).toBeVisible({ timeout: 15_000 });
    };
    const back = page.locator('.tripv-return');
    await open('2027-01-12T20:30:00+02:00', true);
    await expect(back).toHaveText(/^Τελευταίο για πίσω: ~?23:\d\d 609\s*από «.+»$/, { timeout: 15_000 });
    await expect(back).toBeInViewport({ ratio: 1 });
    await page.locator('.tripv-swap').click(); // on the way back there is nothing to say
    await expect(page.locator('.tripv-back')).toBeVisible();
    await expect(chips(page).first()).toBeVisible({ timeout: 15_000 });
    await expect(back).toHaveCount(0);
    await page.goto('about:blank');
    await open('2027-01-12T10:00:00+02:00', true);
    await page.waitForTimeout(1500); // the plan is over: it is said at its end
    await expect(back).toHaveCount(0);
    await page.goto('about:blank');
    await open('2027-01-12T20:30:00+02:00', false);
    await page.waitForTimeout(1500);
    await expect(back).toHaveCount(0);
  });

  test('a small phone (320×568): the time panel shows its whole button, and nothing sticks out of the card', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.clock.setFixedTime(new Date('2026-12-28T10:00:00+02:00'));
    await page.goto('/?demo&debug#/trip?stop=149');
    await page.locator('.tripv-whenbtn').click({ timeout: 15_000 });
    await expect(page.locator('.wh-go')).toBeInViewport({ ratio: 1 });
    await page.locator('.wh-go').click();
    const card = page.locator('.tripv-card.is-open');
    await expect(card.locator('.tripv-flag')).toBeVisible({ timeout: 15_000 });
    const [c, f] = [await card.boundingBox(), await card.locator('.tripv-flag').boundingBox()];
    expect(f.x + f.width).toBeLessThanOrEqual(c.x + c.width - 16); // the card's own inset
    // the whole title, with the time, at mid (one line, 14 px at the least) and at up (24 px, two lines at most): U4
    await page.addStyleTag({ content: ':root { --font: Arial, "Liberation Sans", sans-serif !important; }' }); // CI's own font is wider than a phone's
    const title = page.locator('.tripv-title');
    const whole = () => title.evaluate((e) => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight + 1);
    for (const [state, sizes, height] of [['full', [24], 58], ['half', [14, 15, 16, 17], 20]]) {
      await page.evaluate((x) => window.__app.sheet.snap(x), state);
      await expect(page.locator('.tripv-head')).toHaveClass(state === 'full' ? /is-up/ : /^(?!.*is-up)/);
      await expect(title).toHaveText(/^Φύγε περίπου στις \d\d:\d\d$/);
      expect(sizes).toContain(await title.evaluate((e) => parseFloat(getComputedStyle(e).fontSize)));
      expect(await title.evaluate((e) => e.offsetHeight)).toBeLessThanOrEqual(height);
      expect(await whole(), state).toBe(true);
    }
  });

  test('step by step hides «Λιγότερο περπάτημα», and back brings it back (TEL-499)', async ({ page }) => {
    await page.goto('/?demo#/trip?stop=1011');
    const less = page.locator('.tripv-less');
    await expect(less).toBeVisible({ timeout: 15_000 });
    await page.locator('.tripv-go').click();
    await expect(page.locator('.tg')).toBeVisible();
    await expect(less).toBeHidden();
    await page.setViewportSize({ width: 375, height: 667 }); // a short phone still shows the whole button
    await expect(page.locator('.tg-btn')).toBeInViewport({ ratio: 1 });
    await page.locator('.tripv-head button[aria-label="Πίσω"]').click();
    await expect(less).toBeVisible();
  });

  test('a recent place: the search opens the trip to it; back is the place view, ✕ is home', async ({ page }) => {
    await seed(page, { place: PLACE });
    await page.goto('/?demo#/');
    await page.locator('#search-input').click();
    await page.locator('#search-list .sr', { hasText: 'Δοκιμή' }).click();
    await expect(page.locator('.tripv')).toBeVisible();
    const hash = decodeURIComponent(new URL(page.url()).hash);
    expect(hash).toBe('#/trip?lat=38.28900&lng=21.78500&name=Δοκιμή');
    await expect(page.locator('.tripv')).toContainText('Δοκιμή');
    expect(page.url()).not.toMatch(START);
    const values = await page.evaluate(() => Object.keys(localStorage).map((k) => localStorage.getItem(k)));
    for (const v of values) expect(v).not.toMatch(/38\.2466/);
    await page.locator('.tripv-head button[aria-label="Πίσω"]').click();
    await expect(page).toHaveURL(/#\/pin\?lat=38\.28900&lng=21\.78500$/);
    await page.goBack();
    await expect(page.locator('.tripv')).toBeVisible();
    await page.locator('.tripv-head button[aria-label="Κλείσιμο"]').click();
    await expect(page).toHaveURL(/#\/$/);
  });

  test('no trip: «Άλλος προορισμός» opens home with the search open', async ({ page }) => {
    await page.goto('/?demo#/trip?lat=38.50000&lng=21.70000&name=Far'); // north of the city box
    const other = page.locator('.tripv button', { hasText: 'Άλλος προορισμός' });
    await expect(other).toBeVisible();
    await other.click();
    await expect(page).toHaveURL(/#\/$/);
    await expect(page.locator('#search-panel')).toBeVisible();
    await expect(page.locator('#search-input')).toBeFocused();
  });

  test('codes stay strings: a Corfu stop with a leading zero', async ({ page }) => {
    await page.goto('/?demo#/corfu/trip?stop=0015');
    await expect(page.locator('.tripv')).toBeVisible();
    expect(new URL(page.url()).hash).toBe('#/corfu/trip?stop=0015');
    await expect(page.locator('.view-head', { hasText: 'Η στάση δεν βρέθηκε' })).toHaveCount(0);
  });

  test('English: no Greek in the header of the trip view', async ({ page }) => {
    await seed(page, { settings: { lang: 'en' } });
    await page.goto('/?demo#/trip?stop=1011');
    await expect(chips(page).first()).toBeVisible();
    const greek = /[Ͱ-Ͽἀ-῿]/;
    const head = page.locator('.tripv-head');
    expect(await head.locator('.tripv-title').textContent()).not.toMatch(greek);
    for (const b of await head.locator('button').all()) expect(await b.getAttribute('aria-label')).not.toMatch(greek);
  });
});

test.describe('trip, no location', () => {
  test('not demo: a toast, then the stop, within 3 s', async ({ page }) => {
    await page.goto('/#/trip?stop=1011'); // no permission: the toast says it was not allowed (as the locate button does)
    await expect(page.locator('#toasts')).toContainText('Δεν δόθηκε άδεια τοποθεσίας', { timeout: 3000 });
    await expect(page).toHaveURL(/#\/stop\/1011$/, { timeout: 3000 });
  });

  test('demo: the trip starts from the city centre', async ({ page }) => {
    await page.goto('/?demo#/trip?stop=1011');
    await expect(chips(page).first()).toBeVisible();
    expect(page.url()).not.toMatch(START);
  });
});

// TEL-295: the chosen trip drawn on the map. The map may be the no-map stand-in here (no WebGL, tiles blocked), so the
// test records what the view asks of window.__app.map (?debug) instead of looking at pixels.
test.describe('trip on the map', () => {
  test.use({ permissions: ['geolocation'], geolocation: { latitude: 38.2466123, longitude: 21.7346123 } });

  const spyMap = (page) => page.evaluate(() => {
    const m = window.__app.map;
    const calls = (window.__mapCalls = []);
    for (const k of ['setOverlay', 'clearOverlay', 'setMarkers', 'clearMarkers', 'fitTo']) {
      const f = m[k].bind(m);
      m[k] = (...a) => { calls.push({ k, id: typeof a[0] === 'string' ? a[0] : null, fc: k === 'setOverlay' ? JSON.stringify(a[1]) : null, n: k === 'fitTo' ? a[0]?.length : null }); return f(...a); };
    }
  });
  const calls = (page) => page.evaluate(() => window.__mapCalls);
  const open = async (page) => {
    await page.goto('/?demo&debug#/');
    await page.waitForFunction(() => window.__app?.map);
    await spyMap(page);
    await page.evaluate(() => { location.hash = '#/trip?stop=1011'; });
    await expect(chips(page).first()).toBeVisible();
    await expect.poll(async () => (await calls(page)).some((c) => c.k === 'setMarkers' && c.id === 'trip')).toBe(true);
  };

  test('opening a trip draws trip- overlays and the trip markers, and fits the map once', async ({ page, net }) => {
    await open(page);
    const c = await calls(page);
    expect(c.some((x) => x.k === 'setOverlay' && /^trip-\d+$/.test(x.id))).toBe(true);
    // first a frame on you and the destination (2 points), then the trip itself; one more trip fit at most, when the
    // card replaces the loading rows and mid gets its real height (TEL-178)
    const fits = c.filter((x) => x.k === 'fitTo');
    expect(fits.filter((x) => x.n === 2).length).toBeLessThanOrEqual(1);
    expect(fits.filter((x) => x.n > 2).length).toBeGreaterThanOrEqual(1);
    expect(fits.filter((x) => x.n > 2).length).toBeLessThanOrEqual(2);
    // the drawing asks nothing of anyone: no new blocked request once the plan is on screen
    const before = net.blocked.length;
    await page.waitForTimeout(500);
    expect(net.blocked.slice(before).filter((u) => !/routing\.openstreetmap\.de|openfreemap/.test(u))).toEqual([]);
  });

  test('a tap on the second option redraws the trip and fits again', async ({ page }) => {
    await open(page);
    test.skip(await chips(page).count() < 2, 'one option only');
    const rides = async () => (await calls(page)).filter((x) => x.k === 'setOverlay').map((x) => x.fc).join('|');
    const n = (await calls(page)).length;
    const was = await rides();
    // the second card sits under the open one, below mid: a tap there without dragging the sheet up first
    await chips(page).nth(1).dispatchEvent('click');
    await expect.poll(async () => (await calls(page)).slice(n).some((x) => x.k === 'fitTo')).toBe(true);
    const after = (await calls(page)).slice(n);
    expect(after.some((x) => x.k === 'setMarkers' && x.id === 'trip')).toBe(true);
    expect(await rides()).not.toBe(was);
  });

  // TEL-511: the first card is the timetable's (202 first); then the stops say that the 303 is live, so it goes first.
  const openThenLive = async (page) => {
    const read = (f) => JSON.parse(readFileSync(new URL(`../../web/data/${f}`, import.meta.url), 'utf8'));
    const data = buildIndex(read('stops.json'), read('lines.json'), read('routes.json')), tt = read('timetable.json');
    const now = msOf('2027-01-12', 11 * 60 + 20), board = boardAt(dataAt(data, tt, now), tt, now, now + 75 * 60000);
    let answer;
    const gate = new Promise((r) => { answer = r; });
    await page.route(/\/api\/patra\/live\//, async (r) => {
      const code = r.request().url().split('/').pop();
      await gate;
      const vehicles = (await board(code)).vehicles.map((v) => {
        const rt = data.routeByCode.get(v.routeCode);
        if (rt.lineCode !== '303') return v;
        const start = v.etaSec - rt.legSec.slice(0, rt.stops.indexOf(code)).reduce((a, b) => a + b, 0); // one vehicle code per trip
        return { ...v, live: true, lat: 38.22, lng: 21.74, vehicleCode: `V${v.routeCode}${Math.round(start / 60)}` };
      });
      await r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify({ fetchedAt: now, vehicles }) }).catch(() => {});
    });
    await page.context().setGeolocation({ latitude: 38.220762, longitude: 21.737198 });
    await page.clock.setFixedTime(new Date(now));
    await page.goto('/?debug#/');
    await page.waitForFunction(() => window.__app?.map);
    await spyMap(page);
    await page.evaluate(() => { location.hash = '#/trip?lat=38.26745&lng=21.75787&name=D'; });
    await expect(page.locator('.tripv-card.is-open')).toContainText('202');
    return answer;
  };
  const rides = async (page) => (await calls(page)).filter((x) => x.k === 'setOverlay').map((x) => x.fc).join('|');

  test('the live answers put another option first: it opens, with its title, map and «Ξεκίνα» (TEL-511)', async ({ page }) => {
    const answer = await openThenLive(page);
    const was = await rides(page), n = (await calls(page)).length;
    answer();
    const first = page.locator('.tripv-card').first();
    await expect(first).toContainText('303');
    await expect(first).toHaveClass(/is-open/);
    await expect(page.locator('.tripv-card.is-open')).toHaveCount(1);
    await expect(page.locator('.tripv-peek')).toContainText('303');
    expect(await rides(page)).not.toBe(was);
    expect((await calls(page)).slice(n).some((x) => x.k === 'fitTo')).toBe(true);
    await page.locator('.tripv-go').click();
    await expect(page.locator('.tripv-peek')).toContainText('303');
  });

  test('the user touched the card before the live answers: the open option stays (TEL-511)', async ({ page }) => {
    const answer = await openThenLive(page);
    await page.locator('.tripv-card.is-open .tripv-card-head').click();
    answer();
    await expect(page.locator('.tripv-card').first()).toContainText('303');
    await expect(page.locator('.tripv-card.is-open')).toContainText('202');
    await expect(page.locator('.tripv-peek')).toContainText('202');
  });

  test('leaving the trip clears every trip- overlay and the trip markers', async ({ page }) => {
    await open(page);
    const drawn = new Set((await calls(page)).filter((x) => x.k === 'setOverlay' && /^trip-/.test(x.id)).map((x) => x.id));
    const n = (await calls(page)).length;
    await page.evaluate(() => { location.hash = '#/'; });
    await expect(page.locator('.tripv')).toHaveCount(0);
    const after = (await calls(page)).slice(n);
    for (const id of drawn) expect(after.some((x) => x.k === 'clearOverlay' && x.id === id), id).toBe(true);
    expect(after.some((x) => x.k === 'clearMarkers' && x.id === 'trip')).toBe(true);
  });
});
