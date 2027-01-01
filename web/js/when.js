// «Πότε φεύγεις;» (TEL-174): the panel that picks now / leave at / arrive by, inside the trip sheet (js/trip-view.js).
// Two pick-one rows (UI-PROTOCOL U25: mode and day), an hour : minute wheel and one button. No network, no storage.
import { h } from './ui.js';
import { t, N_, locale } from './i18n.js';
import { wallOf, msOf, addDays, coversDay } from './timetable.js';

const MIN = 60000;
const DAYS = 5; // today and the next four
const STEP = 5; // minutes
const ROW = 40; // px of one wheel row (css/trip.css --wh-row)
const pad = (n) => String(n).padStart(2, '0');

const MODES = [['now', N_('Τώρα')], ['leave', N_('Φύγε στις')], ['arrive', N_('Φτάσε ως')]];
const dayFmt = (ymd, opts) => new Intl.DateTimeFormat(locale(), { ...opts, timeZone: 'UTC' }).format(new Date(`${ymd}T12:00:00Z`));
const dm = (ymd) => `${Number(ymd.slice(8))}/${Number(ymd.slice(5, 7))}`;

// The pill's text: «Τώρα», «Φύγε στις 14:00», «Φτάσε ως 09:00».
export function whenText(when) {
  if (!when) return t('Τώρα');
  const { min } = wallOf(when.at);
  const clock = `${pad(Math.floor(min / 60))}:${pad(min % 60)}`;
  return when.mode === 'arrive' ? t('Φτάσε ως {clock}', { clock }) : t('Φύγε στις {clock}', { clock });
}
// The line over the options: «Δευτέρα 28/12», and the service when it is not the usual one of that weekday.
export const SERVICE = { holiday: N_('Εορταστικά δρομολόγια'), saturday: N_('Δρομολόγια Σαββάτου'), sunday: N_('Δρομολόγια Κυριακής'), none: N_('Σχεδόν κανένα λεωφορείο') };
export function dayText(service) {
  const day = `${dayFmt(service.ymd, { weekday: 'long' })} ${dm(service.ymd)}`;
  const extra = !service.natural && SERVICE[service.use];
  return extra ? `${day} · ${t(extra)}` : day;
}
// The days the panel offers from `now`: none when the timetable file is too old.
export function daysFrom(tt, now = Date.now()) {
  const { ymd } = wallOf(now);
  return Array.from({ length: DAYS }, (_, i) => addDays(ymd, i)).filter((d) => coversDay(tt, d));
}

// A pick-one row, coded as the ☰ menu's theme row (js/app.js): rebuilt on every choice, which is what moves the lens.
export function pickRow(label, options, value, onPick) {
  const row = h('div', { class: 'theme-row', role: 'radiogroup', 'aria-label': label });
  const paint = (cur, focus) => {
    row.replaceChildren(...options.map(([v, main, sub]) => h('button', {
      type: 'button', class: 'theme-opt', role: 'radio', 'aria-checked': String(v === cur), tabindex: v === cur ? '0' : '-1',
      onclick: () => pick(v),
    }, h('span', {}, main, sub ? h('small', {}, sub) : null))));
    if (focus) row.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
  };
  const pick = (v) => { paint(v, row.contains(document.activeElement)); onPick(v); };
  row.addEventListener('keydown', (e) => {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key] || 0;
    const i = [...row.children].indexOf(document.activeElement);
    if (!step || i < 0) return;
    e.preventDefault();
    pick(options[(i + step + options.length) % options.length][0]);
  });
  paint(value);
  return { bar: h('div', { class: 'theme-bar', 'data-lens': true }, row), paint };
}

// One column of the wheel: a list that snaps; the row in the middle is the value. Arrow keys work too.
function wheel(label, values, value, onChange) {
  let i = Math.max(0, values.indexOf(value));
  const rows = values.map((v, j) => h('span', { class: 'wh-row', onclick: () => go(j) }, pad(v)));
  const col = h('div', { class: 'wh-col', role: 'spinbutton', tabindex: '0', 'aria-label': label, 'data-own-scroll': true,
    'aria-valuemin': String(values[0]), 'aria-valuemax': String(values.at(-1)) }, ...rows);
  const mark = () => {
    rows.forEach((r, j) => r.classList.toggle('on', j === i));
    col.setAttribute('aria-valuenow', String(values[i]));
    col.setAttribute('aria-valuetext', pad(values[i]));
  };
  const set = (j) => { if (j === i || !values.length) return; i = j; mark(); onChange(values[i]); };
  const go = (j, smooth = true) => {
    const to = Math.max(0, Math.min(values.length - 1, j));
    col.scrollTo({ top: to * ROW, behavior: smooth && !matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'instant' });
    set(to);
  };
  let ready = false; // the first scroll to the value is ours, not a choice
  col.addEventListener('scroll', () => { if (ready) set(Math.max(0, Math.min(values.length - 1, Math.round(col.scrollTop / ROW)))); }, { passive: true });
  col.addEventListener('keydown', (e) => {
    const step = { ArrowDown: 1, ArrowUp: -1, PageDown: 3, PageUp: -3 }[e.key];
    if (!step) return;
    e.preventDefault();
    go(i + step, false);
  });
  mark();
  return { el: col, place: () => { col.scrollTop = i * ROW; ready = true; } };
}

// → { el, title(), place() }: place() once it is on the page (the wheels scroll to the value).
// onTitle: the question changed with the mode; onPick(when | null): null = now.
export function whenPanel(tt, when, { onPick, onTitle }) {
  const days = daysFrom(tt);
  const start = wallOf(when?.at ?? Math.ceil((Date.now() + MIN) / (STEP * MIN)) * STEP * MIN);
  let mode = when?.mode || 'leave';
  let ymd = days.includes(start.ymd) ? start.ymd : days[0];
  let hour = Math.floor(start.min / 60), minute = start.min % 60;
  const at = () => msOf(ymd, hour * 60 + minute);
  const go = h('button', { type: 'button', class: 'g-pill primary wh-go', 'data-mid-end': '1', onclick: () => { if (!past()) onPick({ mode, at: at() }); } }, h('span', {}));
  const past = () => at() < Date.now() - MIN;
  const check = () => {
    const p = past();
    go.setAttribute('aria-disabled', String(p));
    go.firstChild.textContent = p ? t('Αυτή η ώρα έχει περάσει') : t('Δες διαδρομές');
  };
  const title = () => (mode === 'arrive' ? t('Πότε θες να φτάσεις;') : t('Πότε φεύγεις;'));
  const modes = pickRow(t('Ώρα διαδρομής'), MODES.map(([v, s]) => [v, t(s)]), mode, (v) => {
    if (v === 'now') { onPick(null); return; }
    mode = v; onTitle(title());
  });
  const today = wallOf(Date.now()).ymd;
  const name = (d) => (d === today ? t('Σήμερα') : d === addDays(today, 1) ? t('Αύριο') : dayFmt(d, { weekday: 'short' }));
  const dayRow = pickRow(t('Ημέρα'), days.map((d) => [d, name(d), dm(d)]), ymd, (v) => { ymd = v; check(); });
  dayRow.bar.classList.add('wh-days');
  const hh = wheel(t('Ώρα'), Array.from({ length: 24 }, (_, i) => i), hour, (v) => { hour = v; check(); });
  const mm = wheel(t('Λεπτά'), Array.from({ length: 60 / STEP }, (_, i) => i * STEP), minute, (v) => { minute = v; check(); });
  check();
  const el = h('div', { class: 'tripv-when' }, modes.bar, dayRow.bar,
    h('div', { class: 'wh-wheel tabular' }, hh.el, h('span', { class: 'wh-colon', 'aria-hidden': 'true' }, ':'), mm.el), go);
  return { el, title, place: () => { hh.place(); mm.place(); } };
}
