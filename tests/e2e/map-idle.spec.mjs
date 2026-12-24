// TEL-418: a map nobody touches must not keep the phone drawing (battery, iPhone Low Power Mode).
import { test, expect } from './mock.mjs';

test.use({ permissions: ['geolocation'], geolocation: { latitude: 38.2466, longitude: 21.7346 } });

test('the location dot pulses three beats, rests, and pulses again on a tap on «where am I»', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('patra-bus:loc-granted', '1'));
  await page.goto('/?demo#/');
  const dot = page.locator('.user-dot');
  await expect(dot).toBeAttached({ timeout: 15000 });
  const pulse = () => dot.evaluate((d) => {
    const a = d.getAnimations({ subtree: true }).find((x) => x.animationName === 'user-ping');
    return a && { state: a.playState, beats: a.effect.getTiming().iterations };
  });
  expect((await pulse()).beats).toBe(3);
  await dot.evaluate((d) => d.getAnimations({ subtree: true }).forEach((a) => a.finish())); // no 7 s wait
  expect((await pulse()).state).toBe('finished');
  // at rest, nothing on the page repeats for ever
  expect(await page.evaluate(() => document.getAnimations()
    .filter((a) => a.playState === 'running' && a.effect.getTiming().iterations === Infinity).map((a) => a.animationName))).toEqual([]);
  await page.locator('#locate-btn').click();
  await expect.poll(async () => (await pulse()).state).toBe('running');
});
