// What a screen reader, a keyboard and a finger find on the main screens (sweep of 2026-12-25). Each test is one bug that was there.
import { test, expect } from './mock.mjs';

const GPS = { geolocation: { latitude: 38.2466, longitude: 21.7346 }, permissions: ['geolocation'] };
const TRIP = '/?demo&debug#/trip?lat=38.2885&lng=21.7870&name=Test';
const up = (page) => page.evaluate(() => window.__app.sheet.snap('full', { animate: false }));

test.describe('with location', () => {
  test.use(GPS);
  // a normal Monday morning: at some minutes of a holiday the demo's trip has one option only, without «Προτεινόμενο»
  test.beforeEach(({ page }) => page.clock.install({ time: new Date('2026-12-28T10:00:00+02:00') }));

  test('the map says «Η θέση σου» for the user, in both languages, and no «Map marker»', async ({ page }) => {
    await page.goto('/?demo&debug#/stop/1011');
    const me = page.locator('.user-mk');
    await expect(me).toHaveAttribute('aria-label', 'Η θέση σου');
    await expect(page.locator('.stopv .atile').first()).toBeVisible();
    await expect(page.locator('[aria-label="Map marker"]')).toHaveCount(0);
    await page.goto('/?demo&debug#/settings');
    await page.getByRole('radio', { name: 'English' }).click();
    await expect(me).toHaveAttribute('aria-label', 'Your location');
  });

  test('trip: a card says its line and whether the time is live', async ({ page }) => {
    await page.goto(TRIP);
    const first = page.locator('.tripv-card-head').first();
    await expect(first).toHaveAttribute('aria-label', /^Επιλογή 1: .*, Γραμμή \S+, .*(Ζωντανή ώρα|Ώρα από το πρόγραμμα|Εκτίμηση), Προτεινόμενο$/);
  });

  test('trip: a closed card opens from any point of it', async ({ page }) => {
    await page.goto(TRIP);
    await expect(page.locator('.tripv-card:not(.is-open)').first()).toBeAttached();
    await up(page);
    const card = page.locator('.tripv-card:not(.is-open)').first();
    const key = await card.locator('.tripv-card-head').getAttribute('data-key');
    await card.scrollIntoViewIfNeeded();
    await card.click({ position: { x: 20, y: 6 } }); // the padding above the row
    await expect(page.locator(`.tripv-card.is-open [data-key="${key}"]`)).toHaveCount(1);
  });

  test('trip: with one option only, «Ξεκίνα» is whole at mid', async ({ page }) => {
    // the demo's own trip, cut to its first bus option (on a Sunday the hospital has only the 601)
    await page.route('**/js/demo.js', async (r) => {
      const js = await (await r.fetch()).text();
      const cut = js.replace('export function demoTrip(', `export function demoTrip(res) {
        return res?.itineraries ? { ...res, itineraries: res.itineraries.filter((it) => it.kind !== 'walk').slice(0, 1) } : res;
      }
      function wholeTrip(`);
      expect(cut).not.toBe(js);
      await r.fulfill({ contentType: 'text/javascript', body: cut });
    });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(TRIP);
    await expect(page.locator('.tripv-go')).toBeVisible();
    await expect(page.locator('.tripv-card')).toHaveCount(1);
    await expect(page.locator('.tripv-hint')).toHaveCount(0);
    // the sheet glides when the option arrives: measure once the button has stayed put for 400 ms
    let last = null;
    await expect.poll(async () => {
      const was = last;
      last = await page.locator('.tripv-go').evaluate((el) => Math.round(el.getBoundingClientRect().bottom));
      return was === last;
    }, { intervals: [400] }).toBe(true);
    // whole = above the sheet's own bottom edge, 8 px over the screen's
    expect(last).toBeLessThanOrEqual(844 - 8);
    expect(await page.evaluate(() => window.__app.sheet.state)).toBe('half');
  });

  test('step by step: the focus goes to the new title, not to the top of the page', async ({ page }) => {
    await page.goto(TRIP);
    await page.locator('.tripv-go').focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('.tripv-title')).toBeFocused();
  });
});

test('up, the map buttons under the sheet take no focus', async ({ page }) => {
  await page.goto('/?demo&debug#/stop/1011');
  await expect(page.locator('.stopv .atile').first()).toBeVisible();
  await up(page);
  await expect(page.locator('#fabs-bottom')).toHaveJSProperty('inert', true);
  await page.evaluate(() => window.__app.sheet.snap('half', { animate: false }));
  await expect(page.locator('#fabs-bottom')).toHaveJSProperty('inert', false);
});

test('bus: ⓘ at mid shows its notes on the screen', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await page.goto('/?demo&debug#/stop/1011');
  await page.locator('a.atile-live').first().click();
  await page.locator('.bv').getByRole('button', { name: 'Πληροφορίες' }).click();
  await expect(page.locator('.bv-legend')).toBeInViewport({ ratio: 1 });
});

test('home, up: the arrival under a favourite keeps the 16 px inset (U2)', async ({ page }) => {
  await page.addInitScript(() => {
    const b = JSON.parse(localStorage.getItem('patra-bus:v2'));
    localStorage.setItem('patra-bus:v2', JSON.stringify({ ...b, favorites: [{ code: '1011', city: 'patra' }] }));
  });
  await page.goto('/?demo&debug#/');
  await expect(page.locator('.hm-fav')).toHaveCount(1);
  await up(page);
  const tile = page.locator('.hm-fav .atile').first();
  await expect(tile).toBeVisible();
  const [box, width] = [await tile.boundingBox(), page.viewportSize().width];
  expect(Math.round(box.x)).toBe(16);
  expect(Math.round(width - box.x - box.width)).toBe(16);
});

test('up, a long title wraps instead of «…» on a 320 px phone (U4)', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/?demo&debug#/report');
  const title = page.locator('.card-title');
  await expect(title).toHaveText('Αναφορά προβλήματος');
  await expect(page.locator('.card-head.is-up')).toBeVisible();
  expect(await title.evaluate((e) => [e.scrollWidth <= e.clientWidth, e.scrollHeight <= e.clientHeight])).toEqual([true, true]);
});

test('a place\'s suggestions are buttons that say which one is chosen', async ({ page }) => {
  await page.goto('/?demo&debug#/place?id=home');
  await page.locator('#plc-q').fill('Πανεπιστημίου');
  const row = page.locator('.plc-sr').first();
  await expect(row).toHaveAttribute('aria-pressed', 'false');
  await row.click();
  await expect(row).toHaveAttribute('aria-pressed', 'true');
});
