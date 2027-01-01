// TEL-513: a stop with no arrivals shows the next buses of the timetable, never as LIVE. The clock is fixed: the
// timetable depends on the day.
import { test, expect } from './mock.mjs';

const open = async (page, url, at) => {
  await page.clock.install({ time: new Date(at) });
  await page.goto(url);
};
const body = (page) => page.locator('.stopv-body');

test('no arrivals: the next buses by the timetable, and they move on with the clock', async ({ page }) => {
  await open(page, '/?demo=nosvc#/stop/1011', '2026-12-26T10:00:00Z'); // 12:00 in Athens, a day with the Sunday service
  await expect(body(page)).toContainText('Επόμενα με το πρόγραμμα');
  await expect(body(page)).toContainText('Σήμερα δρομολόγια Κυριακής');
  await expect(body(page)).toContainText('περίπου 12:11');
  await expect(body(page).locator('.atile, .atile-dot')).toHaveCount(0);
  await expect(body(page)).not.toContainText('LIVE');
  await page.clock.fastForward(13 * 60000);
  await expect(body(page).locator('.stopv-next')).toBeVisible();
  await expect(body(page)).not.toContainText('12:11');
});

test('«no more today» only when citybus.gr says so and every line of the stop is known', async ({ page }) => {
  await open(page, '/?demo=nosvc#/stop/434', '2026-12-28T21:50:00Z'); // 23:50
  await expect(body(page)).toContainText('Για σήμερα τέλος');
  await expect(body(page)).toContainText('Αύριο με το πρόγραμμα · Εορταστικά δρομολόγια');
  await expect(body(page)).toContainText('περίπου 06:35');
});

test('when the arrivals fail to load the timetable is there, next to «try again»', async ({ page }) => {
  await open(page, '/?demo=error#/stop/434', '2026-12-28T21:50:00Z');
  await expect(body(page)).toContainText('Δεν φορτώθηκαν οι αφίξεις');
  await expect(body(page)).toContainText('Αύριο με το πρόγραμμα');
  await expect(body(page)).not.toContainText('Για σήμερα τέλος');
  await expect(body(page).locator('.stopv-retry')).toBeVisible();
});

test('Corfu has no timetable: the card stays as it was', async ({ page }) => {
  await open(page, '/?demo=nosvc#/corfu/stop/402', '2026-12-28T10:00:00Z');
  await expect(body(page)).toContainText('Καμία προγραμματισμένη άφιξη αυτή τη στιγμή');
  await expect(body(page).locator('.stopv-next')).toHaveCount(0);
});
