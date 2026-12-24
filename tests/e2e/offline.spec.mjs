// After one online visit the service worker serves the app shell (and the stops data) with the network gone.
import { test, expect } from './mock.mjs';

test.use({ serviceWorkers: 'allow' });

test('app shell loads offline after the first visit', async ({ page, context }) => {
  await page.goto('/');
  await expect(page.getByText('Telematica · Πάτρα')).toBeVisible();
  // Installed (shell precached) and controlling this page (clients.claim on activate).
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true);

  await context.setOffline(true);
  const res = await page.reload();
  expect(res.fromServiceWorker(), 'the navigation is answered by the service worker').toBe(true);
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);

  await expect(page.getByText('Telematica · Πάτρα')).toBeVisible();
  await expect(page.locator('#search-input')).toBeVisible();
  // Static data came from the cache too: stop search still works.
  await page.locator('#search-input').fill('πανεπιστημιου αρεθα');
  await expect(page.getByRole('option').filter({ hasText: '#1011' })).toBeVisible();
});

// TEL-68: no wait for the next 20 s poll (it took 30–45 s on a phone).
test('arrivals are fetched as soon as the connection is back', async ({ page, context, net }) => {
  await page.goto('/#/stop/1011');
  await expect(page.locator('.stopv .atile').first()).toBeVisible();
  await page.evaluate(() => navigator.serviceWorker.ready);
  await context.setOffline(true);
  await page.waitForTimeout(500);
  await context.setOffline(false);
  // inside the floor: brought forward to it, never fired early
  const at = (await page.locator('.stopv-foot-text').textContent()).match(/(\d+)/g).map(Number);
  expect(net.liveCalls.length).toBe(1);
  expect(at.at(-1), 'seconds to the next refresh').toBeLessThanOrEqual(15);
});
