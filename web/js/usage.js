// Anonymous daily usage counts (CLAUDE.md rule 4, worker/src/counters.js). The only thing sent is { metric, city }:
// "new_device" once, the first time the app ever opens on the device; "open" at most once per device per Athens day;
// "active_week" at most once per Athens week (Monday to Sunday) and "active_month" once per calendar month (TEL-397);
// "returned_week" once a week, with "active_week", only when the device also sent "active_week" the week before (TEL-467);
// "install" once, on the first launch as an installed app (iPhone included: there is no appinstalled event there). Nothing is sent until the user said «Ναι» (js/stats-ask.js or Settings, TEL-501), when the
// browser sends Global Privacy Control, in ?demo, or anywhere but the production site (previews, localhost).
// The day, week and month already sent and the flags stay on the device (store.js), never on the server.
import { API_BASE, DEMO } from './api.js';
import { getSettings, setSetting } from './store.js';
import { cityId } from './cities.js';
import { currentPlatform } from './platform.js';

export const PROD_ORIGIN = 'https://costgal.github.io';

const DAY_FORMAT = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Athens', year: 'numeric', month: '2-digit', day: '2-digit' });

// Athens 'YYYY-MM-DD' -> the Monday of its week, same format. Pure date arithmetic, no time zone involved.
export function weekOf(day) {
  const d = new Date(day + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
}

// Monday 'YYYY-MM-DD' -> the Monday of the week before. Arithmetic on UTC noon, like weekOf(), so a change of clock
// (summer / winter time) or of year cannot move it.
export function lastWeekOf(week) {
  const d = new Date(week + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() - 7);
  return d.toISOString().slice(0, 10);
}

export const usageAllowed = ({ settings, origin, demo, gpc }) =>
  settings?.usageStats === true && origin === PROD_ORIGIN && !demo && gpc !== true;

// POST without waiting on the page: true only when the worker answered 2xx (a failure is retried on the next launch).
async function postCount(body) {
  try {
    const res = await fetch(`${API_BASE}/api/count`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true, credentials: 'omit',
    });
    return res.ok;
  } catch {
    return false;
  }
}

// Called once after boot. Never throws, never shows anything. -> the metrics sent, e.g. ['open'] (for tests).
export async function reportUsage({
  settings = getSettings(),
  set = setSetting,
  origin = globalThis.location?.origin,
  demo = DEMO,
  gpc = globalThis.navigator?.globalPrivacyControl,
  installed,
  city = cityId(),
  now = Date.now(),
  post = postCount,
} = {}) {
  const sent = [];
  try {
    if (!usageAllowed({ settings, origin, demo, gpc })) return sent;
    const today = DAY_FORMAT.format(now);
    // new_device: a device that already sent "open" or "install" before TEL-397 was counted then, so it is not new now.
    if (settings.usageNew !== true) {
      if (settings.usageDay || settings.usageInstall) set('usageNew', true);
      else if (await post({ metric: 'new_device', city })) {
        set('usageNew', true);
        sent.push('new_device');
      }
    }
    if (settings.usageDay !== today && (await post({ metric: 'open', city }))) {
      set('usageDay', today);
      sent.push('open');
    }
    const week = weekOf(today);
    // Read before active_week replaces it: usageWeek is only set after a successful POST, so it proves the device was
    // counted that week.
    const prevWeek = settings.usageWeek;
    if (prevWeek !== week && (await post({ metric: 'active_week', city }))) {
      set('usageWeek', week);
      sent.push('active_week');
      // returned_week: only together with this week's active_week. Never with new_device, so one open sends at most 5.
      // Known limit (TEL-467): if this POST fails it is lost, not retried: next time usageWeek is already this week and
      // nothing on the device says the week before was counted. The count can be a little low, never double.
      if (prevWeek === lastWeekOf(week) && !sent.includes('new_device') && (await post({ metric: 'returned_week', city }))) {
        sent.push('returned_week');
      }
    }
    const month = today.slice(0, 7);
    if (settings.usageMonth !== month && (await post({ metric: 'active_month', city }))) {
      set('usageMonth', month);
      sent.push('active_month');
    }
    const isApp = installed ?? currentPlatform().mode === 'app';
    if (isApp && settings.usageInstall !== true && (await post({ metric: 'install', city }))) {
      set('usageInstall', true);
      sent.push('install');
    }
  } catch { /* counting must never get in the way */ }
  return sent;
}
