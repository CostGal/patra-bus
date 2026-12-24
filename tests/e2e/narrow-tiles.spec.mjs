// TEL-66, TEL-185: on narrow phones an arrival tile shows the whole destination, and the countdown never meets the ΠΡΟΓΡ. badge.
import { readFileSync } from 'node:fs';
import { test, expect } from './mock.mjs';

const names = ['', 'corfu/'].flatMap((d) => {
  const j = JSON.parse(readFileSync(new URL(`../../web/data/${d}lines.json`, import.meta.url), 'utf8'));
  return (j.lines || j).flatMap((l) => l.routes.map((r) => r.name));
});
const vehicle = (o) => ({ lineCode: '609', routeCode: '6091', routeName: 'ΝΟΣΟΚΟΜΕΙΟ', live: false, vehicleCode: null, lat: null, lng: null, departureMins: 19, etaSec: 1140, ...o });

for (const [width, text] of [[320, 100], [360, 100], [375, 100], [390, 110], [390, 130]]) { // text: the phone's text size, %
  test(`${width} px, text ${text}%: no destination is cut and no countdown covers the badge`, async ({ page }) => {
    await page.setViewportSize({ width, height: 667 });
    const cors = { 'access-control-allow-origin': '*' };
    await page.route('http://localhost:8787/**', (route) => route.fulfill({ headers: cors, json: route.request().url().includes('/stats/')
      ? { samples: 40, medianDelaySec: 240, p80DelaySec: 300 } // the «+4» mark, the widest badge
      : { fetchedAt: Date.now(), vehicles: [vehicle(), vehicle({ etaSec: 7630, departureMins: 127 }), vehicle({ live: true, vehicleCode: 'V1', lat: 38.26, lng: 21.75, etaSec: 90 })] } }));
    await page.goto('/#/stop/1011');
    await expect(page.locator('.stopv .atile')).toHaveCount(3);
    await expect(page.locator('.stopv .atile-usual:visible')).toHaveCount(2);
    await page.addStyleTag({ content: `html { font-size: ${text}% !important; }` });
    const { titleCase } = await import('../../web/js/text.js');
    const bad = await page.evaluate((list) => {
      const out = [];
      for (const tile of document.querySelectorAll('.stopv .atile')) {
        const dest = tile.querySelector('.atile-dest'), box = (q) => tile.querySelector(q)?.getBoundingClientRect();
        for (const name of list) {
          dest.textContent = name;
          if (dest.scrollHeight > dest.clientHeight + 1) out.push(`cut: ${name}`);
          const num = box('.atile-num');
          for (const b of [box('.atile-flag'), box('.atile-usual')]) {
            if (b && b.right > num.left && b.left < num.right && b.bottom > num.top && b.top < num.bottom) out.push(`overlap: ${name}`);
          }
        }
      }
      return [...new Set(out)];
    }, [...new Set(names)].map(titleCase));
    expect(bad).toEqual([]);
  });
}
