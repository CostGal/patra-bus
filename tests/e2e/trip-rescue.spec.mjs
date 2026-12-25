// Step by step when the trip goes wrong (TEL-514): a late bus, a lost change, a bus that has gone. A day of buses from the
// timetable stands behind the live answers (scripts/trip-bench.mjs), so a test only makes one of them late.
// The trip: 804 from the south to the centre, a change to 202 or 602. A Tuesday, 11:20.
import { readFileSync } from 'node:fs';
import { test, expect } from './mock.mjs';
import { buildIndex } from '../../web/js/data.js';
import { dataAt, msOf } from '../../web/js/timetable.js';
import { busesOf, liveOf, offsets } from '../../scripts/trip-bench.mjs';

const read = (f) => JSON.parse(readFileSync(new URL(`../../web/data/${f}`, import.meta.url), 'utf8'));
const data = buildIndex(read('stops.json'), read('lines.json'), read('routes.json')), tt = read('timetable.json');
const OURS = '8041_680', T0 = msOf('2027-01-12', 11 * 60 + 20), MIN = 60000;
const HOME = { latitude: 38.18819, longitude: 21.70621 }, TO = '#/trip?lat=38.26376&lng=21.75182&name=D';

test.describe('step by step goes wrong', () => {
  test.use({ permissions: ['geolocation'], geolocation: HOME });

  // → { asked, go(ms), late(min), vanish() }: go lets time pass, 20 s at a time, as the stops are asked
  async function start(page, { lang = 'el' } = {}) {
    if (lang !== 'el') await page.addInitScript((l) => { const k = 'patra-bus:v2', s = JSON.parse(localStorage.getItem(k)); s.settings = { ...s.settings, lang: l }; localStorage.setItem(k, JSON.stringify(s)); }, lang);
    // a phone that sends its position; page.setGeolocation stamps it with the real clock, not the test's
    await page.addInitScript(() => {
      window.__pos = { latitude: 38.18819, longitude: 21.70621, speed: 0 };
      const fix = () => ({ timestamp: Date.now(), coords: { accuracy: 10, heading: null, altitude: null, altitudeAccuracy: null, ...window.__pos } });
      Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition: (ok) => ok(fix()), watchPosition: (ok) => { ok(fix()); return setInterval(() => ok(fix()), 5000); }, clearWatch: clearInterval } });
    });
    const d = dataAt(data, tt, T0), day = busesOf(d, tt, T0, false), asked = [];
    let now = T0, delay = 0, gone = false;
    const route = d.routeByCode.get('8041'), ours = day.get('8041').find((b) => b.id === OURS);
    day.set('8041', day.get('8041').filter((b) => b !== ours)); // on the road, so live all the time, however late
    const answer = async (code) => {
      const res = await liveOf(d, day, now)(code), i = route.stops.indexOf(code), at = i < 0 || gone ? 0 : ours.dep + delay + offsets(route)[i];
      if (at >= now) { delete res.noService; res.vehicles.push({ routeCode: '8041', lineCode: '804', etaSec: (at - now) / 1000, live: true, vehicleCode: OURS, lat: 38.2, lng: 21.7 }); }
      return res;
    };
    await page.route(/\/api\/patra\/live\//, async (r) => {
      const code = r.request().url().split('/').pop();
      asked.push({ code, now });
      await r.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'application/json', body: JSON.stringify(await answer(code)) }).catch(() => {});
    });
    await page.clock.install({ time: T0 });
    await page.goto(`/${TO}`);
    const open = page.locator('.tripv-card.is-open');
    await expect(open).toContainText('602');
    await expect(open).toContainText('LIVE');
    await page.locator('.tripv-go').click();
    await expect(page.locator('.tg')).toBeVisible();
    return {
      asked,
      go: async (ms) => { for (const end = now + ms; now < end;) { now += 20000; const n = asked.length; await page.clock.fastForward(20000); await expect.poll(() => asked.length).toBeGreaterThan(n); await page.waitForTimeout(60); } },
      late: (min) => { delay = min * MIN; },
      vanish: () => { gone = true; },
    };
  }
  const noGps = (page) => page.evaluate(() => { window.__pos.accuracy = 500; });
  const title = (page) => page.locator('.tripv-title');
  const board = async (page, s) => { await s.go(6 * MIN); await page.locator('.tg-btn').click(); await s.go(40000); await expect(title(page)).toHaveText('Μέσα στο 804'); };

  test('a late bus: how much later it comes; no bus is asked faster than every 15 s', async ({ page }) => {
    const s = await start(page);
    await expect(page.locator('.tg-help')).toBeHidden();
    s.late(2);
    await s.go(20000);
    await expect(page.locator('.tg-help')).toBeHidden(); // two minutes are not worth a word
    s.late(8);
    await s.go(40000);
    await expect(title(page)).toHaveText('Πήγαινε στη στάση');
    await expect(page.locator('.tg-hero')).toContainText('LIVE');
    await expect(page.locator('.tg-why')).toHaveText('Έρχεται 8 λεπτά πιο αργά');
    await expect(page.locator('.tg-btn')).toHaveText('Ανέβηκα');
    const at = new Map();
    for (const { code, now } of s.asked.filter((x) => x.now > T0)) { expect(now - (at.get(code) ?? 0)).toBeGreaterThanOrEqual(15000); at.set(code, now); }
  });

  test('a lost change: it is said on the bus, with the next one and another route; one tap goes on with that', async ({ page }) => {
    const s = await start(page), urls = [];
    await board(page, s);
    await expect(page.locator('.tg-help')).toBeHidden();
    page.on('request', (r) => urls.push(r.url()));
    s.late(11);
    await s.go(20000);
    await expect(title(page)).toHaveText('Μέσα στο 804'); // one answer is not enough to say «you miss it»
    await s.go(20000);
    await expect(title(page)).toHaveText('Μάλλον χάνεις το 202');
    await expect(page.locator('.tg-why')).toHaveText('Φεύγει στις 11:57, είσαι εκεί στις 12:01.');
    const rows = page.locator('.tg-alt');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Άλλη διαδρομή');
    await expect(rows.nth(0)).toContainText('602');
    await expect(rows.nth(1)).toContainText('Το επόμενο');
    await expect(rows.nth(1)).toContainText('ΠΡΟΓΡ.');
    await expect(title(page)).toHaveText('Μάλλον χάνεις το 202'); // nothing changes until the tap
    await rows.nth(0).click();
    await expect(page.locator('.tg')).toHaveCount(1);
    await expect(page.locator('.tg-name')).toHaveText('Βοτση');
    await expect(title(page)).toHaveText('Μέσα στο 804');
    await noGps(page);
    await s.go(40000); // the last good position is too old now
    await page.locator('.tg-btn').click();
    await expect(page.locator('.tg-hero')).toContainText('602');
    expect(urls.filter((u) => /38\.188|21\.706/.test(u) && !/routing\.openstreetmap\.de/.test(u))).toEqual([]); // rule 6
    expect(page.url()).not.toMatch(/38\.188|21\.706/);
  });

  test('a lost change: the tap on the next bus of the line keeps the trip', async ({ page }) => {
    const s = await start(page);
    await noGps(page);
    await board(page, s);
    s.late(15);
    await s.go(40000);
    await page.locator('.tg-alt', { hasText: 'Το επόμενο' }).click();
    await expect(title(page)).toHaveText('Μέσα στο 804');
    await expect(page.locator('.tg-help')).toBeHidden();
    await expect(page.locator('.tg-btn')).toBeFocused();
    await page.locator('.tg-btn').click();
    await expect(page.locator('.tg-hero')).toContainText('202');
  });

  test('the bus left the list: said after two answers without it, and «Ανέβηκα» still works', async ({ page }) => {
    const s = await start(page);
    await s.go(6 * MIN);
    s.vanish();
    await s.go(20000);
    await expect(title(page)).toHaveText('Πήγαινε στη στάση');
    await s.go(20000);
    await expect(title(page)).toHaveText('Πέρασε το 804;');
    await expect(page.locator('.tg-hero')).toHaveCount(0); // no countdown to a bus that is not there
    await expect(page.locator('.tg-why')).toContainText('Αν είσαι μέσα, πάτα «Ανέβηκα»');
    await page.locator('.tg-btn').click();
    await expect(title(page)).toHaveText('Μέσα στο 804');
  });

  test('too far to catch it: the bus is still coming, and the next one is offered', async ({ page }) => {
    const s = await start(page);
    await s.go(20000);
    await page.evaluate(() => { window.__pos = { latitude: 38.1955, longitude: 21.7095, speed: 0 }; });
    await s.go(3 * MIN);
    await expect(title(page)).toHaveText('Μάλλον χάνεις το 804');
    await expect(page.locator('.tg-hero')).toContainText('LIVE');
    await expect(page.locator('.tg-alt').first()).toContainText('Το επόμενο');
  });

  test('English: no Greek in the words of the trouble', async ({ page }) => {
    const s = await start(page, { lang: 'en' });
    s.vanish();
    await s.go(80000);
    await expect(title(page)).toHaveText('The 804 disappeared');
    expect(await page.locator('.tg-why').innerText()).not.toMatch(/[\u0370-\u03ff]/);
    await expect(page.locator('.tg-alt').first()).toContainText('The next one');
  });
});
