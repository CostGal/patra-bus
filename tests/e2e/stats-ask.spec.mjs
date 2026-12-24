// TEL-501: the question before the anonymous counts. One tap answers it, it is asked once, never in the first session.
import { test, expect } from './mock.mjs';

const KEY = 'patra-bus:v2';
const stored = (page) => page.evaluate((k) => JSON.parse(localStorage.getItem(k) || '{}').settings?.usageStats, KEY);
// The setup was done on an earlier day and the question was never answered.
const unanswered = (page) => page.addInitScript((k) => {
  if (localStorage.getItem(k)) return;
  localStorage.setItem(k, JSON.stringify({ v: 3, favorites: [], recents: { stop: [], place: [] }, settings: { setupDone: true, lang: 'el' } }));
}, KEY);

test.use({ firstRun: true, viewport: { width: 393, height: 659 } }); // firstRun: without mock.mjs's own answer

for (const [label, value] of [['Ναι', true], ['Όχι', false]]) {
  test(`«${label}» is stored with one tap and the card does not come back`, async ({ page }) => {
    await unanswered(page);
    await page.goto('/?demo#/');
    const card = page.locator('.sa-card');
    await expect(card).toBeVisible();
    await expect(page.locator('.ih')).toBeHidden(); // never both cards
    const [no, yes] = [await card.getByRole('button', { name: 'Όχι' }).boundingBox(), await card.getByRole('button', { name: 'Ναι' }).boundingBox()];
    expect(Math.abs(no.width - yes.width)).toBeLessThan(1); // equal buttons
    expect(await stored(page)).toBeUndefined();
    await card.getByRole('button', { name: label }).click();
    await expect(card.getByRole('status')).toHaveText('Ευχαριστούμε!'); // the same for both answers
    await expect(card).toBeHidden();
    expect(await stored(page)).toBe(value);
    await page.reload();
    await expect(page.locator('#sheet-content')).not.toHaveAttribute('aria-busy', /.*/);
    await page.waitForTimeout(600);
    await expect(card).toBeHidden();
  });
}

test('high and centred over the map, clear of the sheet; touching the map lifts the dim, the card stays', async ({ page }) => {
  await unanswered(page);
  await page.goto('/?demo#/');
  await expect(page.locator('.sa:not(.sa-out) .sa-card')).toBeVisible();
  await page.waitForTimeout(800); // blurred in
  const [card, sheet] = [await page.locator('.sa-card').boundingBox(), await page.locator('#sheet').boundingBox()];
  expect(Math.abs(card.x + card.width / 2 - 393 / 2)).toBeLessThan(1);
  expect(card.y + card.height).toBeLessThan(sheet.y);
  const dim = () => page.locator('.sa-dim').evaluate((e) => Number(getComputedStyle(e).opacity));
  expect(await dim()).toBe(1);
  await page.mouse.click(196, sheet.y - 60); // through the dim, on the map
  await expect.poll(dim).toBe(0);
  await expect(page.locator('.sa-card')).toBeVisible();
});

test('leaving home without an answer counts as «Όχι»', async ({ page }) => {
  await unanswered(page);
  await page.goto('/?demo#/');
  await expect(page.locator('.sa-card')).toBeVisible();
  await page.waitForTimeout(2100);
  await page.evaluate(() => { location.hash = '#/stop/1011'; });
  await expect(page.locator('.sa-card')).toBeHidden();
  expect(await stored(page)).toBe(false);
});

test('first session: the setup, no question; also after its reload', async ({ page }) => {
  await page.goto('/?demo#/');
  await page.locator('.su-skip').click();
  await expect(page.locator('.su')).toHaveCount(0);
  await page.waitForTimeout(600);
  await expect(page.locator('.sa-card')).toBeHidden();
  await page.reload();
  await page.waitForTimeout(1500);
  await expect(page.locator('.sa-card')).toBeHidden();
  expect(await stored(page)).toBeUndefined();
});
