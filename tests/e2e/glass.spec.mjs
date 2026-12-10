// TEL-83: the glass UI (css/glass.css + js/glass.js) is on for everyone, keeps LIVE and scheduled apart,
// and falls back to solid, static surfaces with prefers-contrast: more (reduced transparency has no Playwright
// emulation; it shares the same variables and the same early return in js/glass.js).
import { test, expect } from './mock.mjs';

// the sheet's glass is the layer behind its content (TEL-222)
const sheetFilter = (page) => page.evaluate(() => getComputedStyle(document.querySelector('.sheet'), '::before').backdropFilter);

test('glass: on by default', async ({ page }) => {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/?demo#/stop/1011');
  await expect(page.locator('.stopv .atile:not(.atile-skel)').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.classList.contains('glass'))).toBe(true);
  // Chromium: refraction filter in front of the blur
  await expect(page.locator('html.glass-lens')).toHaveCount(1);
  expect(await sheetFilter(page)).toMatch(/^url\("#g-lens-lg"\) blur\(/);
  // the sticky chip bar has no band at rest; its blur layer shows only once the list scrolls under it
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.stopv-chipbar')).backgroundImage)).toBe('none');
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.stopv-chipbar'), '::before').backdropFilter)).toContain('blur(');
  await page.evaluate(() => { document.getElementById('sheet-body').scrollTop = 120; });
  await expect(page.locator('.sheet.g-scrolled')).toHaveCount(1);
  await page.evaluate(() => { document.getElementById('sheet-body').scrollTop = 0; });
  await expect(page.locator('.sheet.g-scrolled')).toHaveCount(0);
  // the menu morphs out of the ☰ button: clipped and moved while it opens, plain when open
  await page.click('#menu-btn');
  await expect(page.locator('#menu-pop')).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.getElementById('menu-pop').style.clipPath)).toMatch(/^inset\(0px round \d/);
  // …and ☰ has turned into ✕ (and back after closing)
  const icons = () => page.evaluate(() => ['.icon-menu', '.g-x'].map((q) => getComputedStyle(document.querySelector(`#menu-btn ${q}`)).opacity).join(' '));
  await expect.poll(icons).toBe('0 1');
  await page.keyboard.press('Escape');
  await expect(page.locator('#menu-pop')).toBeHidden();
  await expect.poll(icons).toBe('1 0');
  // (the stop's ⋯ menu, which morphed the same way, left the stop header in TEL-227: its two items are on screen now)
  // line chips: one glass lens sits on the selected chip and follows the selection
  const lensOn = () => page.evaluate(() => { const l = document.querySelector('.stopv-chipbar .g-lens').getBoundingClientRect(); const c = document.querySelector('.stopv-chip.on').getBoundingClientRect(); return Math.abs(l.left - c.left) < 2 && Math.abs(l.width - c.width) < 2; });
  await expect.poll(lensOn).toBe(true);
  await page.locator('.stopv-chip').nth(1).click();
  await expect(page.locator('.stopv-chip').nth(1)).toHaveClass(/\bon\b/);
  await expect.poll(lensOn).toBe(true);
  await page.locator('.stopv-chip').first().click();
  // a press lights the button up, release lets it go
  const fab = page.locator('#locate-btn');
  const restBg = await fab.evaluate((el) => getComputedStyle(el).backgroundColor);
  const box = await fab.boundingBox();
  await page.mouse.move(box.x + 10, box.y + 10);
  await page.mouse.down();
  await expect(fab).toHaveClass(/g-press/);
  // a segment of the map capsule (TEL-226), held, pops out like ☰: it grows into a whiter glass circle, then sends out
  // a ring on a tap
  await expect.poll(() => fab.evaluate((el) => parseFloat(getComputedStyle(el).scale) || 1)).toBeGreaterThan(1.02);
  await expect.poll(() => fab.evaluate((el) => getComputedStyle(el).borderTopLeftRadius)).toBe('50%');
  expect(await fab.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(restBg);
  await page.mouse.move(5, 300);
  await page.mouse.up();
  await expect(fab).not.toHaveClass(/g-press/);
  await fab.click();
  await expect(fab).toHaveClass(/g-ping/);
  expect(errors).toEqual([]);
  // tiles inside the sheet are tinted, never a second blur
  expect(await page.evaluate(() => getComputedStyle(document.querySelector('.stopv .atile')).backdropFilter)).toBe('none');
  // LIVE and scheduled still differ in stripe, countdown and pill (same check as smoke.spec.mjs)
  const look = (sel) => page.locator(sel).first().evaluate((el) => {
    const cs = (q) => getComputedStyle(q ? el.querySelector(q) : el);
    return { stripe: cs().borderLeftColor, num: cs('.atile-num').color, pill: cs('.atile-flag').backgroundColor, pillText: cs('.atile-flag').color };
  });
  const [l, s] = [await look('.atile-live'), await look('.atile-sched')];
  for (const k of Object.keys(l)) expect(l[k], `${k} colour`).not.toBe(s[k]);
});

test('glass: solid surfaces with prefers-contrast: more', async ({ page }) => {
  await page.emulateMedia({ contrast: 'more' });
  await page.goto('/?demo#/stop/1011');
  await expect(page.locator('.stopv .atile:not(.atile-skel)').first()).toBeVisible();
  expect(await sheetFilter(page)).toBe('none');
  await expect(page.locator('html.glass-lens')).toHaveCount(0);
  const bg = await page.evaluate(() => getComputedStyle(document.querySelector('.sheet'), '::before').backgroundColor);
  expect(bg).not.toMatch(/rgba\(.*, 0\.\d+\)|color\(srgb .* \/ 0\.\d+\)/);
});

test('menu theme row: one capsule, the lens on the chosen theme; a pick moves it and keeps the menu open (TEL-253, U25)', async ({ page }) => {
  await page.goto('/?demo#/');
  await page.click('#menu-btn');
  await expect(page.locator('#menu-pop')).toBeVisible();
  // the lens sits on the chosen chip, as wide as it, 7 px above and below (bar 62, lens 54)
  const lensOn = (value) => page.evaluate((v) => {
    const bar = document.querySelector('.theme-bar[data-lens]'); const l = bar.querySelector(':scope > .g-lens');
    const c = bar.querySelector(`.theme-opt[data-value="${v}"]`);
    if (!l || l.hidden || c.getAttribute('aria-checked') !== 'true') return false;
    const s = bar.getBoundingClientRect().width / bar.offsetWidth; const a = l.getBoundingClientRect(); const b = c.getBoundingClientRect();
    return Math.abs(a.left - b.left) < 2 && Math.abs(a.width - b.width) < 2 && Math.abs(a.height / s - 54) < 1.5 && Math.abs(bar.offsetHeight - 62) < 1;
  }, value);
  await expect.poll(() => lensOn('auto')).toBe(true);
  await page.locator('.theme-opt[data-value="dark"]').click();
  await expect.poll(() => lensOn('dark')).toBe(true);
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  await expect(page.locator('#menu-pop')).toBeVisible();
  // closed and opened again: the lens is still on the chosen theme
  await page.click('#menu-btn');
  await expect(page.locator('#menu-pop')).toBeHidden();
  await page.click('#menu-btn');
  await expect.poll(() => lensOn('dark')).toBe(true);
});

test('menu theme row: the arrow keys choose the next theme, as radios do (TEL-344)', async ({ page }) => {
  await page.goto('/?demo#/');
  await page.click('#menu-btn');
  await expect(page.locator('#menu-pop')).toBeVisible();
  const chosen = () => page.evaluate(() => document.querySelector('.theme-bar > .theme-row > [aria-checked="true"]').dataset.value);
  const focused = () => page.evaluate(() => document.activeElement?.closest('.theme-bar > .theme-row') ? document.activeElement.dataset.value : null);
  await page.locator('.theme-bar > .theme-row > [data-value="auto"]').focus();
  await page.keyboard.press('ArrowRight');
  await expect.poll(chosen).toBe('light');
  expect(await focused()).toBe('light');
  await page.keyboard.press('ArrowDown');
  await expect.poll(chosen).toBe('dark');
  expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
  await page.keyboard.press('ArrowRight'); // wraps around
  await expect.poll(chosen).toBe('auto');
  await page.keyboard.press('ArrowLeft');
  await expect.poll(chosen).toBe('dark');
  expect(await focused()).toBe('dark');
  await expect(page.locator('#menu-pop')).toBeVisible();
});

test('report menu (TEL-358): the kinds grow out of the row as a card, and go back into it', async ({ page }) => {
  await page.goto('/?demo#/');
  await page.click('#menu-btn');
  await expect.poll(() => page.evaluate(() => document.getElementById('menu-pop').style.clipPath)).toMatch(/^inset\(0px round \d/);
  const row = page.locator('#menu-pop .pop-main button.pop-item[aria-expanded]');
  const card = page.locator('#menu-pop .pop-sub');
  const rowBox = await row.boundingBox();
  // the first frame: still about the row's height, around the row. The spring steps by the time since the last
  // frame (up to 33 ms), so on a busy machine the "first" frame was already further on (TEL-379). The clock stands
  // still until the next frame starts, then moves one 60 Hz frame (16 ms): other loops that read it in between
  // (the menu's own spring, the theme lens) no longer add time to the card's first step.
  const first = await page.evaluate(() => new Promise((done) => {
    const real = performance.now.bind(performance);
    let t = real();
    performance.now = () => t;
    requestAnimationFrame(() => { t += 16; }); // asked before the click, so it runs before the card's first step
    document.querySelector('#menu-pop .pop-main button.pop-item[aria-expanded]').click();
    requestAnimationFrame(() => {
      performance.now = real;
      const c = document.querySelector('#menu-pop .pop-sub');
      const m = c.style.clipPath.match(/inset\(0px 0px ([\d.]+)px/);
      done({ top: c.getBoundingClientRect().top, visible: c.offsetHeight - parseFloat(m ? m[1] : 0) });
    });
  }));
  expect(Math.abs(first.top - rowBox.y)).toBeLessThan(12);
  expect(first.visible).toBeLessThan(rowBox.height + 24);
  // settled: the whole card, inside the panel, over a menu that can't be pressed
  await expect.poll(() => card.evaluate((el) => el.style.getPropertyValue('--rp-sub'))).toBe('1.000');
  const panel = await page.locator('#menu-pop').boundingBox();
  const open = await card.boundingBox();
  expect(open.y).toBeGreaterThanOrEqual(panel.y);
  expect(open.y + open.height).toBeLessThanOrEqual(panel.y + panel.height);
  expect(await page.locator('#menu-pop .pop-main').evaluate((el) => el.inert)).toBe(true);
  // back: into the row, and nothing is left on the menu
  await card.locator('button.pop-item').click();
  await expect(card).toBeHidden();
  const main = await page.locator('#menu-pop .pop-main').evaluate((el) => ({ inert: el.inert, sub: el.style.getPropertyValue('--rp-sub'), filter: getComputedStyle(el).filter }));
  expect(main).toEqual({ inert: false, sub: '', filter: 'none' });
  await expect(row).toBeFocused();
});

test('glass: no shine under the finger; round buttons pop out unclipped; rows get a highlight, not grey', async ({ page }) => {
  // the report's ✕ (the kit's .g-circle in .card-head); it was the lines list's ← until TEL-248 removed that page
  await page.goto('/?demo#/report');
  // a pressed round button grows a lot and stays inside the sheet's scroller (the sheet leaves room above its first row)
  const back = page.locator('#sheet .card-head > .btn.round');
  await expect(back).toBeVisible();
  const box = await back.boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y - 30, { steps: 4 });
  await expect.poll(() => back.evaluate((el) => parseFloat(getComputedStyle(el).scale) || 1)).toBeGreaterThan(1.2);
  const fits = await page.evaluate(() => document.querySelector('#sheet .card-head > .btn.round').getBoundingClientRect().top - document.getElementById('sheet-body').getBoundingClientRect().top);
  expect(fits).toBeGreaterThanOrEqual(0);
  // no light under the finger: no radial gradient (the kit's .g-circle keeps its fixed top sheen), no finger position variables
  expect(await back.evaluate((el) => getComputedStyle(el).backgroundImage)).not.toMatch(/radial-gradient/);
  expect(await back.evaluate((el) => el.style.getPropertyValue('--gx'))).toBe('');
  // pressed above its neighbours
  expect(await back.evaluate((el) => parseInt(getComputedStyle(el).zIndex, 10))).toBeGreaterThan(1);
  await page.mouse.up();

  // a list row does not grow and does not turn grey: a soft highlight fades in behind it instead
  // a recent stop on the home (it was a line of the lines list until TEL-248)
  await page.evaluate(() => {
    const st = JSON.parse(localStorage.getItem('patra-bus:v2') || '{}');
    st.recents = { stop: [{ code: '1011', city: 'patra' }], place: [] };
    localStorage.setItem('patra-bus:v2', JSON.stringify(st));
  });
  await page.goto('/?demo&debug#/');
  const row = page.locator('a.stop-row').first();
  await expect(row).toBeVisible();
  await page.evaluate(() => window.__app.sheet.snap('full', { animate: false })); // the recents sit under the Places
  await page.waitForTimeout(300);
  const r = await row.boundingBox();
  await page.mouse.move(r.x + 100, r.y + r.height / 2);
  await page.mouse.down();
  await expect(row).toHaveClass(/g-press/);
  await expect.poll(() => row.evaluate((el) => getComputedStyle(el, '::before').opacity)).toBe('1');
  expect(await row.evaluate((el) => getComputedStyle(el).scale)).toBe('none');
  expect(await row.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe('rgba(0, 0, 0, 0)');
  await page.mouse.up();
});

test('glass: the sheet has three states: a floating card at peek and half, solid and edge to edge at full', async ({ page }) => {
  test.slow(); // TEL-379: about 40 steps with waits; under a full parallel run it went past the 20 s budget
  await page.goto('/?demo&debug#/stop/1011');
  await expect(page.locator('.stopv .atile:not(.atile-skel)').first()).toBeVisible();
  const seen = new Set();
  for (let i = 0; i < 4; i++) {
    await page.locator('#sheet-handle').dispatchEvent('click'); // a tap walks the states
    await page.waitForTimeout(150);
    seen.add(await page.evaluate(() => document.getElementById('sheet').dataset.state));
  }
  expect([...seen].sort()).toEqual(['full', 'half', 'peek']);
  // the card behind the content, once the sheet has settled in a state
  const card = async (state) => {
    await page.evaluate((s) => window.__app.sheet.snap(s, { animate: false }), state);
    await page.waitForTimeout(100);
    return page.evaluate(() => {
      const sheet = document.getElementById('sheet');
      const cs = getComputedStyle(sheet, '::before');
      const r = sheet.getBoundingClientRect();
      return { t: parseFloat(sheet.style.getPropertyValue('--sheet-t')), left: parseFloat(cs.left), radiusBottom: parseFloat(cs.borderBottomLeftRadius), cardBottom: r.top + r.height - parseFloat(cs.bottom), screen: innerHeight, bg: cs.backgroundColor };
    });
  };
  const peek = await card('peek');
  const half = await card('half');
  const full = await card('full');
  expect([peek.t, half.t, full.t]).toEqual([0, 1, 2]);
  // peek and half: a rounded card with a margin, ending above the bottom of the screen
  for (const c of [peek, half]) {
    expect(c.left).toBeGreaterThan(4);
    expect(c.radiusBottom).toBeGreaterThan(10);
    expect(c.cardBottom).toBeLessThan(c.screen - 4);
  }
  // full: edge to edge, to the bottom, square at the bottom, and solid (no see-through glass)
  expect(full.left).toBe(0);
  expect(full.radiusBottom).toBe(0);
  expect(Math.abs(full.cardBottom - full.screen)).toBeLessThan(2);
  expect(full.bg).not.toMatch(/\/ 0\.\d|, 0\.\d+\)$/);
  // the map stays still when the sheet goes to or from full; between low and mid it glides the stop to the centre of
  // the part left above the sheet (Apple Maps). The map has no style here (no network), so watch the call itself.
  await page.evaluate(() => {
    window.__recenter = [];
    const api = window.__app.map;
    const orig = api.recenter;
    api.recenter = (p) => { window.__recenter.push(p ? p.code || 'point' : 'user'); orig(p); };
  });
  await page.evaluate(() => window.__app.sheet.snap('full', { animate: false }));
  for (const st of ['half', 'peek', 'half', 'full']) { await page.evaluate((x) => window.__app.sheet.snap(x), st); await page.waitForTimeout(100); }
  expect(await page.evaluate(() => window.__recenter)).toEqual(['1011', '1011']);
  // from full: an easy flick down stops at half; a fast one goes on to peek, and a fast one up from peek reaches full
  const flick = async (from, dy, pause) => {
    await page.evaluate((st) => window.__app.sheet.snap(st, { animate: false }), from);
    await page.waitForTimeout(100);
    const h = await page.locator('#sheet-handle').boundingBox();
    const x = h.x + h.width / 2, y0 = h.y + h.height / 2;
    await page.mouse.move(x, y0);
    // slow: four steps with a pause; fast: one quick stroke. The release speed is measured with performance.now, so
    // the fast stroke runs on a fake clock that moves 10 ms per call: the speed is the same on every machine, however
    // loaded (TEL-233: on a busy runner the real clock made it slower than the 1200 px/s a fast flick needs).
    // The clock starts before the press (TEL-379): the press is the first speed sample, and on the real clock the
    // time until the fake one started counted too, so a busy machine still saw a slow flick.
    if (!pause) {
      await page.evaluate(() => {
        const real = performance.now.bind(performance);
        let t = real();
        window.__realNow = real;
        performance.now = () => (t += 10);
      });
    }
    await page.mouse.down();
    if (pause) for (let i = 1; i <= 4; i++) { await page.mouse.move(x, y0 + (i * dy) / 4); await page.waitForTimeout(pause); }
    else await page.mouse.move(x, y0 + dy, { steps: 3 });
    await page.mouse.up();
    if (!pause) await page.evaluate(() => { performance.now = window.__realNow; });
    await page.waitForTimeout(700);
    return page.evaluate(() => document.getElementById('sheet').dataset.state);
  };
  expect(await flick('full', 160, 40)).toBe('half');
  expect(await flick('full', 270, 0)).toBe('peek');
  expect(await flick('peek', -255, 0)).toBe('full');
  // peek is tight: the handle, the stop's header with its line badges in the subtitle, and the small pills (TEL-224/227)
  await expect(page.locator('.stopv-chipbar')).toBeVisible();
  await page.evaluate(() => window.__app.sheet.snap('peek', { animate: false }));
  await page.waitForTimeout(150);
  const low = await page.evaluate(() => {
    const s = document.getElementById('sheet').getBoundingClientRect();
    const pill = document.querySelector('.stopv-pill.primary').getBoundingClientRect();
    const nm = document.querySelector('.stopv-name');
    const name = nm.getBoundingClientRect(), col = nm.parentElement.getBoundingClientRect();
    const badges = [...document.querySelectorAll('.stopv-chip:not([data-key="*"]) .badge')].map((b) => b.getBoundingClientRect());
    const first = badges[0], last = badges[badges.length - 1];
    return { shown: innerHeight - s.top, below: innerHeight - first.bottom, pillTop: pill.top - innerHeight, oneLine: nm.scrollHeight <= nm.clientHeight + 1,
      gapUnderName: first.top - name.bottom, centreOff: Math.abs((first.left + last.right) / 2 - (col.left + col.right) / 2) };
  });
  expect(low.below).toBeGreaterThan(0); // the line badges are on screen
  expect(low.below).toBeLessThan(30); // and low ends right under them
  expect(low.pillTop).toBeGreaterThan(-12); // directions and ☆ are not shown at low (below the card's edge)
  expect(low.oneLine).toBe(true); // the name is one line: low is the same height for every stop
  expect(low.shown).toBeLessThan(75); // ~66 px (it was 168 here before TEL-227)
  expect(low.gapUnderName).toBeGreaterThan(0); // the badges sit right under the name...
  expect(low.gapUnderName).toBeLessThan(10);
  expect(low.centreOff).toBeLessThan(3); // ...centred
  // and from mid they are the filter chips again, in their own row under the pills
  await page.evaluate(() => window.__app.sheet.snap('half', { animate: false }));
  await page.waitForTimeout(150);
  // from mid the chips are right under the name (and centred), the directions row under them, so the badges cross
  // nothing; the stop's number is at the very bottom of the view
  const mid = await page.evaluate(() => {
    const r = (q) => document.querySelector(q).getBoundingClientRect();
    const kids = [...document.querySelectorAll('.stopv-chip')].map((c) => c.getBoundingClientRect());
    const bar = r('.stopv-chips');
    return { underName: r('.stopv-chips').top - r('.stopv-name').bottom, actsBelow: r('.stopv-acts').top - r('.stopv-chipbar').bottom,
      centreOff: Math.abs((kids[0].left + kids[kids.length - 1].right) / 2 - (bar.left + bar.right) / 2),
      codeLast: document.querySelector('.stopv > .stopv-code').compareDocumentPosition(document.querySelector('.stopv-foot')) === Node.DOCUMENT_POSITION_PRECEDING };
  });
  expect(mid.underName).toBeLessThan(20); // the name is centred on the buttons there
  expect(mid.actsBelow).toBeGreaterThan(0);
  expect(mid.centreOff).toBeLessThan(3);
  expect(mid.codeLast).toBe(true);
  // up: the name grows with the sheet (to 20 px, a little less when its longest word would not fit) and moves to its
  // own row under the buttons; back on the buttons' row as soon as the sheet leaves up
  await page.evaluate(() => window.__app.sheet.snap('full'));
  await expect.poll(() => page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('.stopv-name')).fontSize))).toBeGreaterThanOrEqual(19);
  expect(await page.evaluate(() => document.querySelector('.stopv-head').classList.contains('is-up'))).toBe(true);
  await page.evaluate(() => window.__app.sheet.snap('half'));
  await expect.poll(() => page.evaluate(() => document.querySelector('.stopv-head').classList.contains('is-up'))).toBe(false);
});

test('search in the sheet: ☰ alone at the top, search home only, open = up, closed = back where it was', async ({ page }) => {
  await page.goto('/?demo&debug#/');
  const bar = page.locator('#searchbar');
  await expect(bar).toBeVisible();
  // the ☰ is not part of the search: a round button of its own, above the sheet
  expect(await page.evaluate(() => !document.getElementById('menu-btn').closest('#sheet') && !!document.getElementById('searchbar').closest('#sheet'))).toBe(true);
  // home opens at half; low shows the search and nothing below it
  await expect.poll(() => page.evaluate(() => document.getElementById('sheet').dataset.state)).toBe('half');
  await page.evaluate(() => window.__app.sheet.snap('peek', { animate: false }));
  await page.waitForTimeout(100);
  const low = await page.evaluate(() => {
    const s = document.getElementById('sheet').getBoundingClientRect(); const b = document.getElementById('searchbar').getBoundingClientRect();
    return { below: innerHeight - b.bottom, sheetTop: s.top, barTop: b.top };
  });
  expect(low.barTop).toBeGreaterThan(low.sheetTop);
  expect(low.below).toBeLessThan(40);
  // tap the search: the sheet goes up and the view gives way to the results; Escape puts it back at low
  await page.locator('#search-input').click();
  await expect.poll(() => page.evaluate(() => document.getElementById('sheet').dataset.state)).toBe('full');
  await expect(page.locator('#search-panel')).toBeVisible();
  await expect(page.locator('#sheet-content')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => document.getElementById('sheet').dataset.state)).toBe('peek');
  await expect(page.locator('#sheet-content')).toBeVisible();
  // the ✕ next to the field closes the search (TEL-223 B); the ☰ joins the search row at full and stays the menu
  await page.locator('#search-input').click();
  await expect.poll(() => page.evaluate(() => document.getElementById('sheet').dataset.state)).toBe('full');
  const row = () => page.evaluate(() => {
    const m = document.getElementById('menu-btn').getBoundingClientRect(); const f = document.querySelector('.sb-field').getBoundingClientRect();
    return { dy: Math.abs((m.top + m.bottom) / 2 - (f.top + f.bottom) / 2), gap: f.left - m.right };
  });
  await expect.poll(async () => (await row()).dy, { timeout: 3000 }).toBeLessThan(3); // ☰ centred on the field, once the sheet is up
  expect((await row()).gap).toBeGreaterThan(0); // and to its left, not over it
  await page.locator('#search-close').click();
  await expect.poll(() => page.evaluate(() => document.getElementById('sheet').dataset.state)).toBe('peek');
  await expect(page.locator('#search-panel')).toBeHidden();
  await expect(page.locator('#search-close')).toBeHidden();
  await page.locator('#search-input').click();
  await page.locator('#menu-btn').click();
  await expect(page.locator('#search-panel')).toBeHidden();
  await expect(page.locator('#menu-pop')).toBeVisible();
  await page.keyboard.press('Escape');
  // another view puts its own header in the search's place
  await page.goto('/?demo&debug#/stop/1011');
  await expect(page.locator('.stopv-head')).toBeVisible();
  await expect(bar).toBeHidden();
});

test.describe('touch', () => {
  test.use({ hasTouch: true });
  // TEL-253: while the lens's bubble is out it holds a copy of the row; a pick must repaint the real row, not the copy
  test('menu theme row: a drag from the chosen theme picks where it lets go; a tap during a glide still picks', async ({ page }) => {
    await page.goto('/?demo#/');
    await page.locator('#menu-btn').tap();
    await expect(page.locator('#menu-pop')).toBeVisible();
    const cdp = await page.context().newCDPSession(page);
    const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
    const at = (v) => page.evaluate((v) => { const r = document.querySelector(`.theme-bar > .theme-row > [data-value="${v}"]`).getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, v);
    const chosen = () => page.evaluate(() => document.querySelector('.theme-bar > .theme-row > [aria-checked="true"]').dataset.value);
    const settled = () => page.evaluate(() => { const bar = document.querySelector('.theme-bar'); const l = bar.querySelector(':scope > .g-lens').getBoundingClientRect();
      const c = bar.querySelector(':scope > .theme-row > [aria-checked="true"]').getBoundingClientRect();
      return !bar.classList.contains('g-holding') && Math.abs(l.left - c.left) < 2; });
    await expect.poll(settled).toBe(true);
    // the menu has finished morphing open (while it grows, its clip-path still cuts where a finger can land)
    await expect.poll(async () => { const [x, y] = await at('auto'); return page.evaluate(([x, y]) => document.elementFromPoint(x, y)?.closest('button')?.dataset.value, [x, y]); }).toBe('auto');
    // hold Auto, drag to Dark, let go
    const [x0, y] = await at('auto'); const [x1] = await at('dark');
    await touch('touchStart', x0, y);
    await page.waitForTimeout(100);
    for (let i = 1; i <= 10; i++) { await touch('touchMove', x0 + (x1 - x0) * i / 10, y); await page.waitForTimeout(16); }
    await touch('touchEnd');
    await expect.poll(chosen).toBe('dark');
    await expect.poll(settled).toBe(true);
    expect(await page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
    // a tap on Light, and at once (the bubble still gliding) a tap on Auto: Auto is picked
    for (const v of ['light', 'auto']) { const [x, yy] = await at(v); await touch('touchStart', x, yy); await touch('touchEnd'); await page.waitForTimeout(60); }
    await expect.poll(chosen).toBe('auto');
    await expect.poll(settled).toBe(true);
    await expect(page.locator('#menu-pop')).toBeVisible();
  });
  // TEL-345: the same hold-and-drag on the other two lens rows: the stop's line filter and the trip's options
  for (const [name, url, row, keyOf, perm] of [
    ['stop line filter', '/?demo#/stop/1011', '.stopv-chipbar > .stopv-chips', 'key', false],
    ['trip options', '/?demo#/trip?stop=1011', '.tripv-optbar > .tripv-opts', 'key', true],
  ]) {
    test(`${name}: a drag from the chosen chip picks where it lets go (TEL-345)`, async ({ page, context }) => {
      if (perm) { await context.grantPermissions(['geolocation']); await context.setGeolocation({ latitude: 38.2466123, longitude: 21.7346123 }); }
      await page.goto(url);
      const chipsSel = `${row} > *`;
      await expect(page.locator(chipsSel).first()).toBeVisible();
      await expect.poll(() => page.locator(chipsSel).count(), { timeout: 10000 }).toBeGreaterThanOrEqual(2);
      const cdp = await page.context().newCDPSession(page);
      const touch = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, id: 1 }] });
      const ON = ':is(.on, [aria-pressed="true"], [aria-checked="true"])';
      const chosen = () => page.evaluate(([sel, on, k]) => document.querySelector(`${sel} > ${on}`)?.dataset[k] ?? null, [row, ON, keyOf]);
      const centre = (i) => page.evaluate(([sel, i]) => { const r = document.querySelectorAll(`${sel} > *`)[i].getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; }, [row, i]);
      const settled = () => page.evaluate(([sel, on]) => { const row = document.querySelector(sel); const bar = row.parentElement; const l = bar.querySelector(':scope > .g-lens');
        const c = row.querySelector(`:scope > ${on}`); if (!l || !c) return false;
        return !bar.classList.contains('g-holding') && Math.abs(l.getBoundingClientRect().left - c.getBoundingClientRect().left) < 2; }, [row, ON]);
      await expect.poll(settled).toBe(true);
      const from = await page.evaluate(([sel, on]) => [...document.querySelectorAll(`${sel} > *`)].findIndex((c) => c.matches(on)), [row, ON]);
      const n = await page.locator(chipsSel).count();
      const to = from === n - 1 ? 0 : n - 1;
      const want = await page.evaluate(([sel, i, k]) => document.querySelectorAll(`${sel} > *`)[i].dataset[k], [row, to, keyOf]);
      // hold the chosen chip, drag to the far one, let go
      const [x0, y] = await centre(from); const [x1] = await centre(to);
      await touch('touchStart', x0, y);
      await page.waitForTimeout(100);
      for (let i = 1; i <= 10; i++) { await touch('touchMove', x0 + (x1 - x0) * i / 10, y); await page.waitForTimeout(16); }
      await touch('touchEnd');
      await expect.poll(chosen).toBe(want);
      await expect.poll(settled).toBe(true);
    });
  }
  test('search in the sheet: a tap at low opens the keyboard at the top, then the real field once the sheet is up', async ({ page }) => {
    await page.goto('/?demo&debug#/');
    await expect(page.locator('#searchbar')).toBeVisible();
    await page.evaluate(() => window.__app.sheet.snap('peek', { animate: false }));
    await page.waitForTimeout(100);
    // every focus is written down: on a busy machine the sheet can be up (and the real field focused) before a
    // single look right after the tap (TEL-379)
    await page.evaluate(() => { window.__focus = []; document.addEventListener('focusin', (e) => window.__focus.push(e.target.className || e.target.id), true); });
    await page.locator('#search-input').tap();
    await expect.poll(() => page.evaluate(() => document.getElementById('sheet').dataset.state)).toBe('full');
    await expect.poll(() => page.evaluate(() => document.activeElement.id)).toBe('search-input');
    // the keyboard opened on the hidden field at the top first, while the sheet went up (no pan on iOS)
    expect((await page.evaluate(() => window.__focus))[0]).toBe('kb-proxy');
    await expect(page.locator('#search-panel')).toBeVisible();
  });
});

test('map buttons: one glass capsule; the attribution is a line of text above the sheet, not a button (TEL-226)', async ({ page }) => {
  await page.goto('/?demo#/');
  await expect(page.locator('#locate-btn')).toBeVisible();
  const look = await page.evaluate(() => {
    const cap = getComputedStyle(document.getElementById('map-capsule'));
    const fab = getComputedStyle(document.getElementById('locate-btn'));
    return { capBlur: cap.backdropFilter, fabBlur: fab.backdropFilter, width: document.getElementById('map-capsule').getBoundingClientRect().width };
  });
  expect(look.capBlur).toContain('blur('); // the capsule is the glass…
  expect(look.fabBlur).toBe('none'); // …its buttons are flat segments of it
  expect(look.width).toBe(48);
  // the attribution: MapLibre's control, open (no (i) to tap), in #map-attrib (the style's credits need the network:
  // stand in for them)
  const attrib = page.locator('#map-attrib .maplibregl-ctrl-attrib');
  await expect(attrib).toHaveCount(1);
  await page.evaluate(() => { document.querySelector('#map-attrib .maplibregl-ctrl-attrib').classList.remove('maplibregl-attrib-empty'); document.querySelector('#map-attrib .maplibregl-ctrl-attrib-inner').innerHTML = '<a href="https://openfreemap.org">OpenFreeMap</a> © OpenMapTiles Data from OpenStreetMap'; });
  await expect(page.locator('#map-attrib .maplibregl-ctrl-attrib-button')).toBeHidden();
  await expect(page.locator('#map-attrib a')).toBeVisible();
  // one line, at the left, just above the sheet's edge, and it rides with it
  const at = async () => page.evaluate(() => {
    const a = document.querySelector('#map-attrib .maplibregl-ctrl-attrib').getBoundingClientRect();
    const card = [...document.querySelectorAll('#sheet, #sheet .sheet-body')].map((e) => e.getBoundingClientRect().top).filter((v) => v > 0);
    return { left: a.left, height: a.height, bottom: a.bottom, sheetTop: Math.min(...card) };
  });
  await page.waitForTimeout(600);
  let p = await at();
  expect(p.left).toBeLessThan(20);
  expect(p.height).toBeLessThanOrEqual(17);
  expect(p.sheetTop - p.bottom).toBeGreaterThanOrEqual(0);
  expect(p.sheetTop - p.bottom).toBeLessThan(16);
  const hb = await page.locator('#sheet-handle').boundingBox(); // mid → low: the line follows the sheet down
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + 120, { steps: 6 });
  const drag = await at(); // mid-drag, the same gap: glued to the edge, no lag
  expect(drag.bottom).toBeGreaterThan(p.bottom + 60);
  expect(Math.abs((drag.sheetTop - drag.bottom) - (p.sheetTop - p.bottom))).toBeLessThan(2);
  await page.mouse.move(hb.x + hb.width / 2, hb.y + 300, { steps: 6 });
  await page.mouse.up();
  await page.waitForTimeout(60); // the spring is still moving the sheet: the line moves with it
  const spring = await at();
  expect(Math.abs((spring.sheetTop - spring.bottom) - (p.sheetTop - p.bottom))).toBeLessThan(2);
  await page.waitForTimeout(700);
  const q = await at();
  expect(q.bottom).toBeGreaterThan(p.bottom + 40);
  expect(q.sheetTop - q.bottom).toBeLessThan(16);
});

test.describe('search near me', () => {
  test.use({ permissions: ['geolocation'], geolocation: { latitude: 38.2466, longitude: 21.7346 } });
  test('search in the sheet: the empty field lists the nearby stops (computed on the device)', async ({ page }) => {
    await page.goto('/?demo#/');
    await expect(page.locator('#searchbar')).toBeVisible();
    await page.waitForTimeout(500); // the first fix (permission already granted: no prompt)
    await page.locator('#search-input').click();
    await expect(page.locator('#search-list')).toContainText('Κοντινές στάσεις');
  });
});

test.describe('touch close', () => {
  test.use({ hasTouch: true });
  test('search in the sheet: a tap on ✕ closes the search with the keyboard up', async ({ page }) => {
    await page.goto('/?demo&debug#/');
    await expect(page.locator('#searchbar')).toBeVisible();
    await page.locator('#search-input').tap();
    await expect.poll(() => page.evaluate(() => document.activeElement.id)).toBe('search-input');
    await page.locator('#search-close').tap();
    await expect(page.locator('#search-panel')).toBeHidden();
    await expect.poll(() => page.evaluate(() => document.getElementById('sheet').dataset.state)).toBe('half');
    expect(await page.evaluate(() => document.activeElement.id)).not.toBe('search-input');
    // and a tap on ☰ with the keyboard up ends the search and opens the menu
    await page.locator('#search-input').tap();
    await expect.poll(() => page.evaluate(() => document.activeElement.id)).toBe('search-input');
    await page.locator('#menu-btn').tap();
    await expect(page.locator('#search-panel')).toBeHidden();
    await expect(page.locator('#menu-pop')).toBeVisible();
    // a second tap closes it
    await page.waitForTimeout(400);
    await page.locator('#menu-btn').tap();
    await expect(page.locator('#menu-pop')).toBeHidden();
  });
});

test('sheet mid fits the view: the first arrival whole, a third of the second (TEL-224, TEL-227)', async ({ page }) => {
  await page.goto('/?demo&debug#/stop/1011');
  const items = page.locator('.stopv-list > li');
  await expect(page.locator('.stopv .atile:not(.atile-skel)').nth(1)).toBeVisible();
  await page.evaluate(() => window.__app.sheet.snap('half', { animate: false }));
  await page.waitForTimeout(300);
  const r = await page.evaluate(() => {
    const cut = innerHeight - 8; // the floating card ends a margin above the screen's bottom
    const [a, b] = [...document.querySelectorAll('.stopv-list > li')].map((li) => li.getBoundingClientRect());
    return { firstWhole: a.bottom <= cut + 1, share: (cut - b.top) / b.height };
  });
  expect(await items.count()).toBeGreaterThan(1);
  expect(r.firstWhole).toBe(true);
  expect(r.share).toBeGreaterThan(0.25); // 30–35% of the next card shows, as in Apple Maps
  expect(r.share).toBeLessThan(0.45);
});
