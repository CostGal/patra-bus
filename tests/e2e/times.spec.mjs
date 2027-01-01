// TEL-450: ☰ → «Δρομολόγια»: every line, then one line's day with the next departure standing out.
import { test, expect } from './mock.mjs';

const at = (page, iso) => page.clock.install({ time: new Date(iso) });

test('timetable: from the menu to a line, its way back, and back with the day kept', async ({ page }) => {
  await at(page, '2027-01-12T10:12:00+02:00'); // an ordinary Tuesday
  await page.goto('/?demo#/');
  await page.click('#menu-btn');
  await page.click('#menu-pop a[href="#/times"]');
  await expect(page.locator('.tt-row')).toHaveCount(17);
  const row = page.locator('.tt-row[href="#/times/601"]');
  await expect(row.locator('.tt-next')).toContainText('10:20');
  await expect(row.locator('.tt-ends')).toContainText('56');
  await row.click();
  await expect(page.locator('.tt-hero b')).toHaveText('10:20');
  await expect(page.locator('.tt-hero')).toHaveAttribute('href', /#\/stop\//);
  await expect(page.locator('.tt-min.is-next')).toContainText('20');
  await expect(page.locator('.tt-min')).toHaveCount(56);
  // the clock moves on: so does the next departure
  await page.clock.runFor(9 * 60000);
  await expect(page.locator('.tt-hero b')).toHaveText('10:35');
  // Saturday, then the way back: both stay in the address and no «next» on another day
  await page.locator('.tt > .theme-bar:not(.tt-ways) > .theme-row > button').nth(1).click();
  await expect(page.locator('.tt-min.is-next')).toHaveCount(0);
  await page.locator('.tt-ways > .theme-row > button').nth(1).click();
  await expect(page.locator('.tt-min')).toHaveCount(42);
  expect(await page.evaluate(() => location.hash)).toBe('#/times/609?day=saturday');
  await page.locator('.tt .card-head > .g-circle').first().click();
  await expect(page.locator('.tt-row')).toHaveCount(17);
  expect(await page.evaluate(() => location.hash)).toBe('#/times?day=saturday');
});

test('timetable: a holiday week is named, and after the last bus it says when the first one is', async ({ page }) => {
  await at(page, '2026-12-28T22:50:00+02:00');
  await page.goto('/?demo#/times/101');
  await expect(page.locator('.tt-day')).toContainText(/Εορταστικά|Holiday/);
  await expect(page.locator('.tt-hero b')).toHaveText('22:40');
  await expect(page.locator('.tt-hero-sub')).toContainText('06:20');
});

test('timetable: Corfu has none, so no menu row and the address goes home', async ({ page }) => {
  await page.goto('/?demo#/corfu/times');
  await expect.poll(() => page.evaluate(() => location.hash)).toBe('#/corfu/');
  await expect(page.locator('#menu-pop a[href*="times"]')).toHaveCount(0);
});
