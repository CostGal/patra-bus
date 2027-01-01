// TEL-123: the Content-Security-Policy in index.html blocks nothing the app needs, on the main screens (?demo).
// The browser reports every blocked load or script as a `securitypolicyviolation` event; none may happen.
import { test, expect } from './mock.mjs';

const SCREENS = ['/?demo#/', '/?demo#/stop/1011', '/?demo#/trip?stop=1011', '/?demo#/settings', '/?demo#/report', '/?demo#/install', '/?demo#/privacy', '/?demo#/times', '/?demo#/times/601', '/?demo#/pin?lat=38.24660&lng=21.73460'];

for (const url of SCREENS) {
  test(`csp: nothing blocked on ${url}`, async ({ page }) => {
    await page.addInitScript(() => {
      window.__csp = [];
      document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.effectiveDirective} ${e.blockedURI}`));
    });
    await page.goto(url);
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(500);
    expect(await page.evaluate(() => window.__csp)).toEqual([]);
  });
}
