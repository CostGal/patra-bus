// TEL-455: the DEV badge and the debug panel. Only on the long-lived `dev` branch's fixed preview
// (docs/CI-AND-DEPLOY.md section 14), or with ?dev in the URL. Nothing here leaves the device (CLAUDE.md rule 4).
import { h, icon } from './ui.js';
import { t, APP_VERSION, APP_BUILD } from './i18n.js';
import { DEMO, lastLive } from './api.js';
import { serverVersion } from './app-update.js';
import { isDevSite, branchMenu, currentBranch, badgeText } from './dev-switch.js';

export const DEV_HOST = 'dev-patra-bus-dev.patra-bus.workers.dev';
// Pure, for tests: is this the dev version?
export const isDevPage = (loc) => !!loc && (loc.hostname === DEV_HOST || /[?&]dev\b/.test(loc.search || ''));
export const IS_DEV = typeof location !== 'undefined' && isDevPage(location);

// The test states: the ?demo modes of js/api.js. '' = real data, 'demo' = demo data.
export const STATES = [
  ['', 'Κανονικά δεδομένα'],
  ['demo', 'Δεδομένα επίδειξης'],
  ['error', 'Server κάτω'],
  ['stale', 'Παλιά δεδομένα'],
  ['late', 'Αργεί μέσα στη διαδρομή'],
  ['nosvc', 'Κανένα δρομολόγιο'],
];

// Pure, for tests: the URL search for a state. Keeps ?dev so the panel stays on after the reload.
export function searchFor(state) {
  const q = new URLSearchParams();
  if (state === 'demo') q.set('demo', '');
  else if (state) q.set('demo', state);
  q.set('dev', '');
  return '?' + q.toString().replace(/=(&|$)/g, '$1');
}

const currentState = () => {
  const q = new URLSearchParams(location.search);
  if (!q.has('demo')) return '';
  return q.get('demo') || 'demo';
};

function loadCss() {
  const href = new URL('../css/dev.css', import.meta.url).href; // next to this file, also when it runs on a branch's page
  if ([...document.querySelectorAll('link[rel="stylesheet"]')].some((l) => l.href === href)) return;
  document.head.append(h('link', { rel: 'stylesheet', href }));
}

// Empties the service worker caches and reloads. Saved places and settings (localStorage) stay.
async function clearAndReload() {
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations?.()) || [];
    await Promise.all(regs.map((r) => r.unregister()));
  } catch { /* ignore */ }
  try { await Promise.all((await caches.keys()).map((k) => caches.delete(k))); } catch { /* ignore */ }
  location.reload();
}

// The app the panel looks at: this one, or the branch on screen (js/dev-switch.js passes its modules).
let app = { DEMO, lastLive, serverVersion, APP_VERSION, APP_BUILD };

let panel = null;
let timer = 0;

function row(label, value) {
  return h('div', { class: 'devp-row' }, h('span', { class: 'devp-k' }, label), h('span', { class: 'devp-v' }, value));
}

async function paint(body) {
  const live = app.lastLive; // missing on a branch from `main` older than the DEV panel
  const srv = await Promise.race([app.serverVersion, new Promise((r) => setTimeout(() => r(undefined), 1500))]);
  const srvText = srv ? `${srv.app} (${srv.build || '?'})` : (app.DEMO ? t('Όχι σε demo') : t('Καμία απάντηση'));
  const ago = live?.at ? Math.round((Date.now() - live.at) / 1000) : null;
  body.replaceChildren(...[
    row(t('Εφαρμογή'), `${app.APP_VERSION} (${app.APP_BUILD})`),
    row(t('Διακομιστής'), srvText),
    row(t('Λειτουργία'), t(STATES.find(([k]) => k === currentState())?.[1] || 'Κανονικά δεδομένα')),
    !live ? null : live.at
      ? [
        row(t('Τελευταία στάση'), `${live.code} · ${t('πριν {s} δλ', { s: ago })}`),
        row(t('Live / προγρ.'), `${live.live} / ${live.sched}`),
        row(t('Χρόνος απάντησης'), `${live.ms} ms`),
        live.error ? row(t('Σφάλμα'), live.error) : null,
      ]
      : row(t('Τελευταία στάση'), t('Άνοιξε μια στάση')),
  ].flat().filter(Boolean));
}

function close() {
  clearInterval(timer);
  panel?.remove();
  panel = null;
}

function head(...kids) {
  return h('div', { class: 'devp-head' }, ...kids, h('button', { type: 'button', class: 'devp-btn', onclick: close }, t('Κλείσιμο')));
}

// The main menu, and the branches as a menu of their own with a way back.
function showMain() {
  clearInterval(timer);
  const body = h('div', { class: 'devp-body' });
  const b = currentBranch();
  panel.replaceChildren(...[
    head(h('span', { class: 'devp-title' }, 'DEV')),
    isDevSite(location) ? h('button', { type: 'button', class: 'devb-row devb-open', onclick: showBranches },
      h('span', { class: 'devb-title' }, b.pr ? h('b', {}, b.pr) : null, b.title), h('small', {}, t('Άλλαξε branch')), icon('chevron')) : null,
    body,
    h('div', { class: 'devp-sub' }, t('Δοκιμή κατάστασης')),
    h('div', { class: 'devp-states' }, STATES.map(([k, label]) => h('button', {
      type: 'button',
      class: 'devp-btn' + (k === currentState() ? ' on' : ''),
      onclick: () => { location.search = searchFor(k); },
    }, t(label)))),
    h('button', { type: 'button', class: 'devp-btn devp-wide', onclick: clearAndReload }, t('Καθάρισμα και φόρτωση ξανά')),
  ].filter(Boolean));
  panel.scrollTop = 0;
  paint(body);
  timer = setInterval(() => paint(body), 2000);
}

function showBranches() {
  clearInterval(timer);
  panel.replaceChildren(head(h('button', { type: 'button', class: 'devp-btn devb-back', onclick: showMain }, icon('chevron-left'), t('Πίσω'))), branchMenu());
  panel.scrollTop = 0;
}

function open() {
  if (panel) return close();
  loadCss();
  panel = h('div', { class: 'devp', role: 'dialog', 'aria-label': t('Εργαλεία dev') });
  document.body.append(panel);
  showMain();
}

// The dev version gets its own name and icon on the home screen, so it is easy to tell apart from the real app.
// iOS reads these when «Add to Home Screen» is pressed, so changing them after load is enough.
function devIdentity() {
  const set = (sel, attr, v) => { const el = document.querySelector(sel); if (el) el.setAttribute(attr, v); };
  set('link[rel="apple-touch-icon"]', 'href', 'icons/dev-icon-180.png');
  set('link[rel="manifest"]', 'href', 'manifest-dev.webmanifest');
  set('meta[name="apple-mobile-web-app-title"]', 'content', 'Tel DEV');
  document.title = 'Telematica DEV';
}

// Turns the DEMO tag into the orange DEV badge that opens the panel. Called from app.js only when IS_DEV, and by
// js/dev-switch.js on a branch's page, with that branch's modules.
export function mountDevBadge(tag, branch) {
  if (branch) app = branch;
  loadCss();
  devIdentity();
  tag.textContent = badgeText();
  tag.classList.add('dev-tag');
  tag.hidden = false;
  tag.title = t('Εργαλεία dev');
  tag.setAttribute('role', 'button');
  tag.tabIndex = 0;
  // Caught on the way down: a branch from `dev` has put its own button on the same tag, and only this one must answer.
  const on = (type, fn) => document.addEventListener(type, (e) => {
    if (e.target !== tag) return;
    e.preventDefault(); e.stopImmediatePropagation();
    fn();
  }, true);
  on('click', open);
  on('pointerdown', () => {});
  document.addEventListener('keydown', (e) => {
    if (e.target !== tag || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault(); e.stopImmediatePropagation();
    open();
  }, true);
}
