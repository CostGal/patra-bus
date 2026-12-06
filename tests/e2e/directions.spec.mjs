// The stop's "Οδηγίες ως εδώ" pill (TEL-322): it opens the trip planner to that stop (js/arrivals-view.js, js/app.js).
// Only the stop's code goes into the app's URL, never the device's position (CLAUDE.md rule 6).
import { test, expect } from './mock.mjs';

test.describe('directions', () => {
  test.use({ permissions: ['geolocation'], geolocation: { latitude: 38.2466123, longitude: 21.7346123 } });
  test('stop: the directions pill opens the trip to the stop', async ({ page }) => {
    await page.goto('/?demo#/stop/1011');
    await page.locator('.stopv-pill.primary').click();
    await expect(page).toHaveURL(/#\/trip\?stop=1011$/);
    await expect(page.locator('.tripv')).toBeVisible();
    expect(page.url()).not.toMatch(/38\.2466|21\.7346/); // the position never goes into the app's URL
  });
});
