// TEL-497: suggestions while typing, and the search field on a slow phone.
import { test, expect } from './mock.mjs';

test('a street with a wrong letter is suggested while typing', async ({ page }) => {
  await page.goto('/#/');
  await page.locator('#search-input').click();
  await page.keyboard.type('Πανεπιστμ');
  await expect(page.locator('#search-list .sr-name', { hasText: /^Πανεπιστημίου$/ })).toBeVisible();
  await page.keyboard.type('ίου 226');
  await expect(page.locator('#search-list .sr-name').first()).toHaveText('Πανεπιστημίου 226');
});

test.describe('slow phone', () => {
  test.use({ hasTouch: true });
  test('the field takes the focus only when it has stopped moving, and keeps letters typed before that', async ({ page }) => {
    await page.goto('/#/');
    await page.waitForSelector('#search-input', { state: 'visible' });
    await page.evaluate(() => document.getElementById('search-input').addEventListener('focus', (e) => { window.topAtFocus = e.target.getBoundingClientRect().top; }));
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 20 });
    const box = await page.locator('#search-input').boundingBox();
    await page.touchscreen.tap(box.x + 60, box.y + box.height / 2);
    await page.evaluate(() => { document.querySelector('.kb-proxy').value = 'Μαι'; });
    await expect(page.locator('#search-input')).toBeFocused();
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
    await expect(page.locator('#search-input')).toHaveValue('Μαι');
    await page.waitForTimeout(1000);
    const moved = await page.evaluate(() => Math.abs(window.topAtFocus - document.getElementById('search-input').getBoundingClientRect().top));
    expect(moved).toBeLessThan(15); // was 60-100 with the fixed 0.3 s wait
  });
});

test('a stop written with «&» or an abbreviation is found as people write it', async ({ page }) => {
  await page.goto('/#/');
  await page.locator('#search-input').click();
  await page.keyboard.type('πανεπιστήμιο και αρεθα');
  await expect(page.locator('#search-list .sr-name').first()).toHaveText('Πανεπιστημίου & Αρέθα');
  await page.locator('#search-input').fill('Πανεπιστήμιο Πατρών');
  await expect(page.locator('#search-list .sr-name', { hasText: 'Πρυτανεία Πανεπ. Πατρών' })).toBeVisible();
  await expect(page.locator('#search-list .sr-name').first()).toHaveText('Πανεπιστημιούπολη Πατρών'); // the place itself, from our own file
});
