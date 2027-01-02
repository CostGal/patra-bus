// App shell and integrator (owner: shell). Boots data + map + sheet, wires location, search, theme and the hash router.
// Views are lazy-loaded modules with `mountX(container, ctx, params) -> { destroy() }` (docs/FRONTEND.md, section 2).
import './boot-city.js'; // must stay first: picks the active city before any other module reads it
import { h, icon, toast, lineBadge, cardHead } from './ui.js';
import { loadData, loadTimetable, hasTimetable, searchStops } from './data.js';
import { bootScreen } from './boot.js';
import { createMapLater } from './map.js';
import { createSheet } from './sheet.js';
import { createSpringLoop } from './motion.js';
import locationService from './location.js';
import { DEMO, fetchLive } from './api.js';
import { getRecents, addRecent, getFavorites, getSettings, setSetting, onChange } from './store.js';
import { t, tn, N_, onLangChange, lang, APP_NAME } from './i18n.js';
import { CITIES, city, cityId, cityName, isCity, setActiveCity } from './cities.js';
import { cityToOffer } from './city-detect.js';
import { parseHash, formatHash, cityHash } from './route.js';
import { searchPlaces, instantPlaces, withoutShownStops } from './geocode.js';
import { loadStreets } from './streets.js';
import { loadPlaces } from './extra-places.js';
import { loadLandmarks } from './landmarks.js';
import { stopKey } from './text.js';
import { haversine, fmtDist, nearestStops, inArea } from './geo.js';
import { pickStartStop } from './start-stop.js';
import { captureInstallPrompt, canInstall, createInstallHint } from './install-view.js';
import { createStatsAsk } from './stats-ask.js';
import { IS_DEV, mountDevBadge } from './dev-tools.js';
import { shareLink } from './share.js';
try { localStorage.removeItem('patra-bus:reminders'); } catch { /* no storage */ } // left by older versions (TEL-351)

// True in the browser session where the first-run setup was shown (also after its reload for another city).
const firstSession = (setup) => {
  try {
    if (setup) sessionStorage.setItem('patra-bus:first', '1');
    return sessionStorage.getItem('patra-bus:first') === '1';
  } catch { return setup; }
};
// Was the page opened on the home view (not a deep link)? Only then the first-run setup may appear.
const bootHome = parseHash(location.hash).path === '/';
// First-run setup (js/setup.js, TEL-74): fetched in parallel with boot, opened just before the first route.
const setupP = import('./setup.js').catch(() => null);
// The stop a cold start opened by itself (TEL-365): not saved as a recent while it stays open (CLAUDE.md rule 6).
let autoStop = null;
// Under the boot screen the start waits for the first fix itself, so that fix does not move the map on its own.
let pickingStart = bootHome && !!globalThis.__boot && !globalThis.__boot.hold;

const $ = (id) => document.getElementById(id);
const root = document.documentElement;
const appEl = $('app');
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const darkMQ = matchMedia('(prefers-color-scheme: dark)');
const title = () => `${APP_NAME} · ${cityName(city(), lang())}`;
const pinName = () => t('Επιλεγμένο σημείο');

let data = null;
let map = null;
let sheet = null;
let ctx = null;

// ---------------------------------------------------------------- theme
const themeMetas = [...document.querySelectorAll('meta[name="theme-color"]:not(#boot-theme)')];
const themeMetaOrig = themeMetas.map((m) => m.content);
const resolveTheme = () => {
  const t = getSettings().theme;
  return t === 'dark' || (t !== 'light' && darkMQ.matches) ? 'dark' : 'light';
};
function applyTheme() {
  const t = getSettings().theme;
  if (t === 'light' || t === 'dark') root.dataset.theme = t;
  else delete root.dataset.theme;
  themeMetas.forEach((m, i) => { m.content = t === 'dark' ? '#1e2227' : t === 'light' ? '#ffffff' : themeMetaOrig[i]; });
  map?.setTheme(resolveTheme());
  paintThemeRow();
}

// ---------------------------------------------------------------- small helpers
const parsePt = (s) => {
  const m = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(s || '');
  return m ? { lat: Number(m[1]), lng: Number(m[2]) } : null;
};
const pinHash = (to) => cityHash(`#/pin?lat=${to.lat.toFixed(5)}&lng=${to.lng.toFixed(5)}`);
// The trip to a stop or a place (TEL-294). City-relative. Only the destination is in it, never the start (CLAUDE.md rule 6).
const tripHash = (dest) => {
  if (dest.stopCode != null) return `#/trip?stop=${encodeURIComponent(String(dest.stopCode))}`;
  const name = String(dest.name || '').trim().slice(0, 80);
  return `#/trip?lat=${dest.lat.toFixed(5)}&lng=${dest.lng.toFixed(5)}${name ? `&name=${encodeURIComponent(name)}` : ''}`;
};
const msgEl = (text) => h('p', { class: 'state-msg' }, text);
const errorState = (text, retry) => h('div', {}, msgEl(text), h('button', { type: 'button', class: 'btn primary', onclick: retry }, t('Δοκίμασε ξανά')));

function lineBadges(stop, max = 6) {
  return stop.lineCodes.slice(0, max).map((c) => lineBadge(data.lineByCode.get(c) || { code: c }));
}
function stopRow(stop, meters) {
  return h('a', { class: 'stop-row', href: cityHash(`#/stop/${encodeURIComponent(stop.code)}`) },
    h('span', { class: 'stop-ico' }, icon('bus')),
    h('span', { class: 'stop-main' },
      h('div', { class: 'stop-name' }, stop.displayName),
      h('div', { class: 'stop-meta' }, `#${stop.code}`, lineBadges(stop))),
    meters != null ? h('span', { class: 'stop-dist' }, fmtDist(meters)) : null,
    h('span', { class: 'chev' }, icon('chevron')));
}
function placeRow(p) {
  return h('a', { class: 'stop-row', href: cityHash(tripHash({ lat: p.lat, lng: p.lng, name: p.name })) },
    h('span', { class: 'stop-ico' }, icon('pin')),
    h('span', { class: 'stop-main' },
      h('div', { class: 'stop-name' }, p.name),
      p.subtitle ? h('div', { class: 'stop-meta' }, p.subtitle) : null),
    h('span', { class: 'chev' }, icon('chevron')));
}
// Recents come from store.js as loose objects: stops {code,…} (or just a code), places {name,subtitle,lat,lng}.
function recentStops(limit = 5) {
  const seen = new Set();
  const out = [];
  for (const r of getRecents('stop')) {
    const code = String(r?.code ?? r?.id ?? r);
    const stop = data.stopByCode.get(code);
    if (stop && !seen.has(code)) { seen.add(code); out.push(stop); }
    if (out.length >= limit) break;
  }
  return out;
}
function recentPlaces(limit = 4) {
  return getRecents('place').filter((p) => p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && p.name).slice(0, limit);
}
const noteStop = (stop) => addRecent('stop', { code: stop.code, name: stop.displayName });

// ---------------------------------------------------------------- popovers
// Scale/fade from the trigger (DESIGN.md §3): transform-origin at the button, not the popover's centre.
// Driven by the shared spring (§2: "popovers" are explicitly in the spring list, not a fixed-duration
// transition), so a quick re-tap while it's still closing reverses from exactly where it is, no jump.
const SETTLE = { damping: 1, response: 0.35 }; // DESIGN.md §2 default for UI moves
function popOrigin(btn, pop) {
  const br = btn.getBoundingClientRect();
  const pr = pop.getBoundingClientRect();
  pop.style.transformOrigin = `${br.left + br.width / 2 - pr.left}px ${br.top + br.height / 2 - pr.top}px`;
}
const pops = [];
function makePopover(btn, pop) {
  let v = 0; // 0 hidden .. 1 shown
  const paint = (val) => { pop.style.opacity = String(val); pop.style.transform = `scale(${0.86 + 0.14 * val})`; };
  const loop = createSpringLoop({
    get: () => v,
    set: (val) => { v = val; paint(val); },
    onSettle: () => { if (v < 0.5) pop.hidden = true; },
  });
  const onDown = (e) => { if (!pop.contains(e.target) && !btn.contains(e.target)) close(false); };
  const onKey = (e) => { if (e.key === 'Escape') { e.stopPropagation(); close(true); } };
  function close(focusBtn) {
    if (pop.hidden) return;
    btn.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onDown, true);
    document.removeEventListener('keydown', onKey, true);
    if (focusBtn) btn.focus();
    if (reduceMotion.matches) { loop.stop(); v = 0; paint(0); pop.hidden = true; return; }
    popOrigin(btn, pop);
    loop.to(0, SETTLE);
  }
  function open() {
    pops.forEach((p) => p.close(false));
    pop.hidden = false;
    btn.setAttribute('aria-expanded', 'true');
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    (pop.querySelector('[aria-checked="true"], [aria-current="page"], a, button'))?.focus();
    popOrigin(btn, pop);
    if (reduceMotion.matches) { loop.stop(); v = 1; paint(1); return; }
    loop.to(1, SETTLE);
  }
  const p = { open, close };
  pops.push(p);
  pop.addEventListener('click', (e) => { if (e.target.closest('a, button:not([data-keep])')) close(false); });
  return p;
}
// Press feedback (DESIGN.md §1): `.sb-btn` has no :active rule of its own. app.css's shared `.press`
// utility (scale .97 on :active, instant down / eased up) covers it — just opt the trigger in.
function pressable(btn) { btn.classList.add('press'); }

// TEL-409: the browser's install prompt fires once, soon after load: keep it for the install buttons.
captureInstallPrompt();
// TEL-409: on home, a glass card just above the sheet offers to install the app (phone, browser tab, until ✕).
// Under the sheet (z 19, like the map buttons): it moves with the sheet up to mid, then the sheet slides over it.
const installHint = createInstallHint({ onHow: () => { location.hash = cityHash('#/install'); } });
document.getElementById('app')?.append(installHint.el);
// TEL-501: once, over the map, the question before the anonymous counts. Never both: the install card waits.
const statsAsk = createStatsAsk({ onYes: () => import('./usage.js').then((m) => m.reportUsage()).catch(() => {}) });
document.getElementById('app')?.append(statsAsk.el);
const updateHints = () => { const home = currentHead === ''; statsAsk.update(home); installHint.update(home && !statsAsk.used); };

// ---------------------------------------------------------------- menu popover (navigation + map theme)
const menuBtn = $('menu-btn');
const menuPop = $('menu-pop');
let menuPopover;

const THEMES = [['auto', 'layers', N_('Αυτόματο')], ['light', 'sun', N_('Φωτεινό')], ['dark', 'moon', N_('Σκοτεινό')]];
// TEL-358: the kinds of report, picked in the menu; the kind is the form's title. The values are report.js's CATEGORIES.
const REPORT_KINDS = [['data', 'alert', N_('Λάθος δεδομένα')], ['app', 'bug', N_('Πρόβλημα εφαρμογής')], ['idea', 'bulb', N_('Πρόταση')], ['other', 'dots', N_('Κάτι άλλο')]];
let resetMenu = () => {}; // back to the menu's main rows, at once; set by buildMenu, called each time the menu opens
// TEL-470: «Μοιράσου την εφαρμογή». The plain home address of the app (no hash, no query, no city, no stop): nothing
// that tracks or tells where the user is (CLAUDE.md rules 4 and 6). Called inside the tap, so the share sheet may open.
async function shareApp() {
  const r = await shareLink({
    title: APP_NAME,
    text: t('Live αφίξεις λεωφορείων σε Πάτρα και Κέρκυρα'),
    url: `${location.origin}${location.pathname.replace(/[^/]*$/, '')}`,
  });
  if (r === 'copied') toast(t('Ο σύνδεσμος αντιγράφηκε'));
  else if (r === 'failed') toast(t('Δεν ήταν δυνατή η κοινοποίηση'));
}

function buildMenu() {
  resetMenu(); // a rebuild (language, city) must not leave the old card's spring running
  const item = (href, ico, label) => h('a', { class: 'pop-item', href: cityHash(href) }, icon(ico), label);
  // TEL-358: the kinds are a glass card that grows out of the report row (DESIGN.md: morph from what you touched) and
  // shrinks back into it, on one spring: 0 = the row's shape, 1 = the whole card. The menu stays under it, blurred and
  // inert; a tap on it goes back. `box` is measured with offset*, which transforms don't change (UI-PROTOCOL U18).
  let subV = 0;
  let box = { dy: 0, h: 0, rowH: 0, r: 0 };
  const paintSub = (val) => {
    subV = val;
    if (val > 0) main.style.setProperty('--rp-sub', val.toFixed(3));
    else main.style.removeProperty('--rp-sub');
    kinds.style.setProperty('--rp-sub', val.toFixed(3));
    kinds.style.transform = `translateY(${(box.dy * (1 - val)).toFixed(1)}px)`;
    kinds.style.clipPath = `inset(0 0 ${((box.h - box.rowH) * (1 - val)).toFixed(1)}px 0 round ${box.r}px)`;
  };
  const subLoop = createSpringLoop({ get: () => subV, set: paintSub, onSettle: () => { if (subV === 0) kinds.hidden = true; } });
  const placeKinds = () => {
    kinds.hidden = false;
    const pad = parseFloat(getComputedStyle(menuPop).paddingTop) || 0;
    const rowTop = main.offsetTop + reportBtn.offsetTop;
    const rowH = reportBtn.offsetHeight;
    const cardH = kinds.offsetHeight;
    const top = Math.max(pad, Math.min(rowTop + rowH / 2 - cardH / 2, menuPop.clientHeight - cardH - pad)); // centred on the row, inside the panel
    kinds.style.top = `${top}px`;
    box = { dy: rowTop - top, h: cardH, rowH, r: parseFloat(getComputedStyle(kinds).borderTopLeftRadius) || 0 };
  };
  const showKinds = (on) => {
    if (on && subV === 0) placeKinds();
    main.inert = on;
    kinds.inert = !on;
    reportBtn.setAttribute('aria-expanded', String(on));
    (on ? backBtn : reportBtn).focus({ preventScroll: true });
    if (reduceMotion.matches) {
      subLoop.stop();
      paintSub(on ? 1 : 0);
      kinds.hidden = !on;
      return;
    }
    subLoop.to(on ? 1 : 0, SETTLE); // from wherever it is: a quick tap on back reverses it
  };
  const reportBtn = h('button', { type: 'button', class: 'pop-item', 'data-keep': '', 'aria-expanded': 'false', onclick: () => showKinds(true) },
    icon('bug'), h('span', { style: { flex: '1' } }, t('Αναφορά προβλήματος')), icon('chevron'));
  const backBtn = h('button', { type: 'button', class: 'pop-item', 'data-keep': '', 'aria-label': t('Πίσω στο μενού'), onclick: () => showKinds(false) },
    icon('chevron-left'), t('Αναφορά'));
  const kinds = h('div', { class: 'pop-sub', hidden: true }, backBtn, h('div', { class: 'pop-sep' }),
    REPORT_KINDS.map(([kind, ico, label]) => item(`#/report?kind=${kind}`, ico, t(label))));
  const main = h('div', { class: 'pop-main' },
    // The active city, one tap from the picker in the settings.
    h('a', { class: 'pop-item pop-city', href: cityHash('#/settings') }, icon('pin'),
      h('span', { class: 'pop-city-name' }, cityName(city(), lang())), h('span', { class: 'pop-city-sub' }, t('Αλλαγή πόλης'))),
    h('div', { class: 'pop-sep' }),
    item('#/', 'home', t('Αρχική')),
    item('#/favorites', 'star', t('Αγαπημένες στάσεις')),
    hasTimetable() ? item('#/times', 'clock', t('Δρομολόγια')) : null, // TEL-450: only a city with a timetable
    h('div', { class: 'pop-sep' }),
    h('div', { class: 'pop-head', id: 'theme-label' }, t('Θέμα')),
    // TEL-253 (UI-PROTOCOL U25): one pick-one row, the chosen theme under the glass lens (js/glass.js: bar[data-lens] >
    // row > chip). paintThemeRow fills the row.
    h('div', { class: 'theme-bar', 'data-lens': true },
      h('div', { class: 'theme-row', role: 'radiogroup', 'aria-labelledby': 'theme-label', onkeydown: onThemeKey })),
    h('div', { class: 'pop-sep' }),
    reportBtn,
    // TEL-409: only in a browser tab; the installed app has no use for it
    canInstall() ? item('#/install', 'install', t('Εγκατάσταση εφαρμογής')) : null,
    // a plain button: the menu closes after it (popover click handler), the share sheet opens from the same tap
    h('button', { type: 'button', class: 'pop-item', onclick: shareApp }, icon('share'), t('Μοιράσου την εφαρμογή')),
    item('#/settings', 'settings', t('Ρυθμίσεις και σχετικά')),
    item('#/privacy', 'shield', t('Απόρρητο και όροι')));
  menuPop.replaceChildren(main, kinds);
  // the menu under the card is inert, so a tap on it lands on the panel itself
  menuPop.onclick = (e) => { if (e.target === menuPop && main.inert) showKinds(false); };
  resetMenu = () => {
    subLoop.stop();
    paintSub(0);
    kinds.hidden = true;
    main.inert = false;
    reportBtn.setAttribute('aria-expanded', 'false');
  };
  paintThemeRow();
}
// The row is rebuilt on every paint, not only re-marked: a rebuilt row is what moves the lens (js/glass.js). Also on
// every open, since a hidden menu can't be measured. Focus that was in the row goes to the chosen theme.
// `.theme-bar > .theme-row` and not `.theme-row`: while the lens's bubble is out (a drag, a glide after a tap) it holds a
// copy of the row, first in the bar; repainting that copy would leave the real row on the old theme.
// A radio group: the arrow keys move to the next theme and choose it, as native radios and the trip's options do
// (TEL-344). Choosing repaints the row (applyTheme), and paintThemeRow puts the focus on the new choice.
function onThemeKey(e) {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key] || 0;
  if (!step) return;
  const list = [...e.currentTarget.children], i = list.indexOf(document.activeElement);
  if (i < 0) return;
  e.preventDefault();
  setSetting('theme', list[(i + step + list.length) % list.length].dataset.value);
}
function paintThemeRow() {
  const row = menuPop.querySelector('.theme-bar > .theme-row');
  if (!row) return;
  const cur = getSettings().theme || 'auto';
  const hadFocus = row.contains(document.activeElement);
  row.replaceChildren(...THEMES.map(([value, ico, label]) => h('button', {
    type: 'button', class: 'theme-opt', role: 'radio', 'data-value': value, 'data-keep': '', 'aria-checked': String(value === cur),
    'aria-label': t(label), title: t(label), onclick: () => setSetting('theme', value),
  }, icon(ico))));
  if (hadFocus) row.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
}

// Runs after the popover consts exist (applyTheme repaints the theme row).
applyTheme();
darkMQ.addEventListener('change', applyTheme);
onChange(applyTheme);

// ---------------------------------------------------------------- sheet <-> map/floating UI
const fabsBottom = $('fabs-bottom');
const mapAttrib = $('map-attrib');
const desktopMQ = matchMedia('(min-width: 900px)');
const toastHost = $('toasts');
const searchbarEl = $('searchbar');
// What the map re-centres on between low and mid: home = the user's location (if the map has it), a stop or a pin =
// that point (route() sets it); other views keep the map still.
let focusPt = null;
let lastSnap = null;
let routeSnap = false; // the snap comes from route(), which moves the map itself
function onSnap({ state, visible, desktop }) {
  fabsBottom.inert = !desktop && state === 'full'; // up, the sheet covers the map buttons: no focus on what cannot be seen
  if (!map) return;
  if (desktop) {
    map.setPadding({ top: 72, bottom: 0, left: sheet.el.offsetWidth, right: 0 });
  } else {
    const top = menuBtn.getBoundingClientRect().bottom + 8;
    map.setPadding({ top, bottom: Math.min(visible, innerHeight * 0.6), left: 0, right: 0 });
  }
  // As in Apple Maps (Kostas, TEL-222): between low and mid the map glides to centre its focus in the part left above
  // the sheet. Only once the sheet is let go (this fires when its target is chosen), never to or from full.
  const from = lastSnap;
  lastSnap = state;
  const lowMid = (from === 'peek' && state === 'half') || (from === 'half' && state === 'peek');
  // Search mode (home) centres on the user; location mode (a stop, a pin) on that point, and stops following the user,
  // or the next GPS fix would pull the map back to them (TEL-227)
  if (!desktop && lowMid && !routeSnap) {
    if (focusPt) { if (locMode !== 'idle') setLocMode('idle'); map.recenter(focusPt); }
    else if (currentHead === '') map.recenter(null);
  }
}
function onMove({ visible, lift, opacity }) {
  // the map buttons stay opaque: past mid the sheet slides over them (z-index, app.css). Fading a glass (backdrop-filter)
  // layer drew it grey for a moment on iPhone (TEL-227)
  fabsBottom.style.transform = lift ? `translateY(${-lift}px)` : '';
  mapAttrib.style.transform = visible ? `translateY(${-visible}px)` : ''; // glued to the sheet's edge, every frame, all the way up
  mapAttrib.style.opacity = String(opacity);
  mapAttrib.style.visibility = opacity < 0.05 ? 'hidden' : '';
  toastHost.style.transform = `translate(-50%, ${-lift}px)`;
  toastHost.style.setProperty('--sheet-vis', `${visible}px`); // a centred toast (TEL-286) sits in the middle of the map left above the sheet
  installHint.el.style.transform = lift ? `translateY(${-lift}px)` : '';
  statsAsk.move(visible);
}

// ---------------------------------------------------------------- locate FAB (idle -> centre -> follow -> compass)
const locateBtn = $('locate-btn');
const northBtn = $('north-btn');
const LOC_ICON = { idle: 'locate', centre: 'locate-fixed', follow: 'locate-fixed', compass: 'compass' };
const LOC_LABEL = {
  idle: N_('Εντοπισμός τοποθεσίας'), centre: N_('Ακολούθησε τη θέση μου'),
  follow: N_('Περιστροφή χάρτη με την πυξίδα'), compass: N_('Σταμάτα την περιστροφή του χάρτη'),
};
const locLabel = (m) => t(LOC_LABEL[m]);
let locMode = 'idle';
let wantFix = false; // the user asked for a location and we are waiting for the first fix
let firstFixHandled = false;
let cityOffered = false; // the "switch city?" offer is shown at most once per launch
const CITY_OFFER_MS = 15000, CITY_HINT_MS = 5000;

function paintLocLabel() {
  locateBtn.setAttribute('aria-label', locLabel(locMode));
  locateBtn.title = locLabel(locMode);
}
function setLocMode(m) {
  locMode = m;
  locateBtn.dataset.mode = m;
  paintLocLabel();
  locateBtn.replaceChildren(icon(LOC_ICON[m]));
  map?.setFollow(m === 'idle' ? 'off' : m);
}
function paintLocating() {
  locateBtn.classList.toggle('locating', wantFix || locationService.status === 'locating');
}
const LOC_ERR = {
  denied: N_('Δεν δόθηκε άδεια τοποθεσίας. Μπορείς να την ενεργοποιήσεις από τις ρυθμίσεις του προγράμματος περιήγησης.'),
  unavailable: N_('Η τοποθεσία δεν είναι διαθέσιμη αυτή τη στιγμή.'),
  insecure: N_('Η τοποθεσία χρειάζεται ασφαλή σύνδεση (https).'),
};
let lastFix = null; // the latest GPS fix, kept only in memory: a trip opens framed on you and the destination (TEL-178)
function onLocation(fix, status) {
  lastFix = fix || lastFix;
  map?.setUserFix(fix);
  if (fix && wantFix) { wantFix = false; setLocMode('centre'); }
  if (!fix && wantFix && status !== 'locating' && status !== 'idle') {
    wantFix = false;
    if (status === 'timeout') toast(t('Δεν βρέθηκε η τοποθεσία σου. Δοκίμασε ξανά.'), { action: { label: t('Ξανά'), onClick: () => requestCentre() } });
    else if (LOC_ERR[status]) toast(t(LOC_ERR[status]));
  }
  // First fix of the session while browsing the home screen inside the active city: show where you are.
  if (fix && !firstFixHandled && !pickingStart && inArea(fix)) {
    firstFixHandled = true;
    if (currentHead === '' && locMode === 'idle') map?.flyTo(fix, 15.5);
  }
  // A real GPS fix inside the other city: offer to switch (TEL-142). The check runs on the device; nothing changes unless the user taps.
  const offer = !cityOffered && cityToOffer(fix, cityId());
  if (offer) {
    cityOffered = true;
    toast(t('Βρίσκεσαι στην {city}. Να αλλάξω πόλη;', { city: cityName(CITIES[offer], lang()) }), { action: { label: t('Αλλαγή πόλης'), onClick: () => switchCity(offer) }, ms: CITY_OFFER_MS });
    // Not tapped (a tap switches the city and ends this toast): a short hint that Settings can do it later.
    setTimeout(() => toast(t('Μπορείς να αλλάξεις πόλη και από τις Ρυθμίσεις.'), { action: { label: t('Ρυθμίσεις'), onClick: () => navigate('#/settings') }, ms: CITY_HINT_MS }), CITY_OFFER_MS);
  }
  paintLocating();
}
function requestCentre() {
  locationService.start();
  const fix = locationService.current;
  if (fix) { wantFix = false; setLocMode('centre'); } else { wantFix = true; }
  paintLocating();
}
locateBtn.addEventListener('click', async () => {
  if (locMode === 'idle') requestCentre();
  else if (locMode === 'centre') setLocMode('follow');
  else if (locMode === 'follow') {
    const ok = await locationService.enableCompass(); // must run inside the click gesture (iOS)
    if (ok) setLocMode('compass');
    else toast(t('Η πυξίδα δεν είναι διαθέσιμη σε αυτή τη συσκευή.'));
  } else setLocMode('follow');
});
northBtn.addEventListener('click', () => map?.resetNorth());
function onBearing(b) {
  const off = Math.abs(b) < 1;
  northBtn.hidden = off;
  northBtn.firstChild.style.transform = `rotate(${-b}deg)`;
}
function onUserMove() { wantFix = false; setLocMode('idle'); paintLocating(); }

// ---------------------------------------------------------------- offline cue
// A persistent pill under the search bar while offline; a toast when the connection returns.
const offlinePill = h('div', { class: 'offline-pill', id: 'offline-pill', role: 'status', hidden: true },
  icon('alert'), h('span', {}, t('Εκτός σύνδεσης — δείχνω αποθηκευμένα δεδομένα')));
appEl.append(offlinePill);
let wasOffline = false;
function paintOnline(announce) {
  const off = navigator.onLine === false;
  offlinePill.hidden = !off;
  appEl.classList.toggle('is-offline', off);
  if (announce && wasOffline && !off) toast(t('Ξανά σε σύνδεση'));
  wasOffline = off;
}
window.addEventListener('online', () => paintOnline(true));
window.addEventListener('offline', () => paintOnline(true));
paintOnline(false);

// ---------------------------------------------------------------- search
const searchInput = $('search-input');
const searchPanel = $('search-panel');
const searchList = $('search-list');
const searchClear = $('search-clear');
// Search messages and the result count are spoken from here, outside the listbox (WCAG 4.1.3). The visible message
// stays where it is, aria-hidden, so nothing moves on screen.
const searchStatus = h('p', { class: 'visually-hidden', role: 'status' });
searchPanel.append(searchStatus);
let statusTimer = 0;
function sayStatus(text) {
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { if (searchStatus.textContent !== text) searchStatus.textContent = text; }, text ? 500 : 0);
}
let searchOpen = false;
let activeIdx = -1;
let rows = [];
let placeTimer = 0;
let placeCtl = null;
let places = { q: '', loading: false, results: [], failed: false };
let sheetBefore = null; // where the sheet was when the search opened (it goes up while the search is open)

function openSearch() {
  if (searchOpen) return;
  searchOpen = true;
  appEl.classList.add('searching');
  sheetBefore = sheet.state;
  if (sheetBefore !== 'full') sheet.snap('full');
  loadStreets(); loadPlaces(); loadLandmarks(); // ready by the first letters
  searchPanel.hidden = false;
  searchInput.setAttribute('aria-expanded', 'true');
  menuPopover.close(false);
  renderSearch();
}
// restore: the user closed it (back, Escape, a tap outside), so the sheet goes back to where it was
function closeSearch(focusMenu = false, restore = false) {
  if (!searchOpen) return;
  searchOpen = false;
  cancelAnimationFrame(kbHandoff);
  kbProxy.value = '';
  if (document.activeElement === kbProxy) kbProxy.blur();
  appEl.classList.remove('searching');
  if (restore && sheetBefore && sheetBefore !== 'full' && sheet.state === 'full') sheet.snap(sheetBefore);
  sheetBefore = null;
  clearTimeout(placeTimer);
  placeCtl?.abort();
  places = { q: '', loading: false, results: [], failed: false };
  searchPanel.hidden = true;
  searchInput.value = '';
  searchInput.setAttribute('aria-expanded', 'false');
  searchInput.removeAttribute('aria-activedescendant');
  searchClear.hidden = true;
  sayStatus('');
  if (focusMenu) menuBtn.focus(); else searchInput.blur();
}

function srRow(id, ico, name, sub, choose) {
  const row = h('div', { class: 'sr', role: 'option', id, 'aria-selected': 'false' },
    h('span', { class: 'sr-ico' }, icon(ico)),
    h('span', { class: 'sr-main' }, h('div', { class: 'sr-name' }, name), sub ? h('div', { class: 'sr-sub' }, sub) : null));
  // keep the keyboard / focus. On mousedown, not pointerdown: there WebKit drops the tap's click (TEL-356)
  row.addEventListener('mousedown', (e) => e.preventDefault());
  row.addEventListener('click', choose);
  rows.push({ row, choose });
  return row;
}
const stopSub = (s) => [`#${s.code}`, ...lineBadges(s, 5)];
function chooseStop(stop) {
  noteStop(stop);
  closeSearch();
  ctx.navigate(`#/stop/${encodeURIComponent(stop.code)}`);
}
function choosePlace(p) {
  if (p.kind === 'stop' && p.stopCode && data.stopByCode.has(String(p.stopCode))) { chooseStop(data.stopByCode.get(String(p.stopCode))); return; }
  addRecent('place', { name: p.name, subtitle: p.subtitle || '', lat: p.lat, lng: p.lng });
  closeSearch();
  ctx.navigate(tripHash({ lat: p.lat, lng: p.lng, name: p.name }));
}
const srHead = (text) => h('div', { class: 'sr-head', role: 'presentation' }, text);

function renderSearch(keepActive = false) {
  const q = searchInput.value.trim();
  const prev = keepActive ? activeIdx : -1;
  rows = [];
  const out = [];
  let n = 0;
  let say = '';
  const msg = (text) => { say = text; return h('p', { class: 'sr-msg', 'aria-hidden': 'true' }, text); };
  const stopRows = (list) => list.map((s) => srRow(`sr-${n++}`, 'bus', s.displayName, stopSub(s), () => chooseStop(s)));
  if (!q) {
    const rs = recentStops(4);
    const rp = recentPlaces(4);
    if (rs.length || rp.length) {
      out.push(srHead(t('Πρόσφατα')), ...stopRows(rs),
        ...rp.map((p) => srRow(`sr-${n++}`, 'history', p.name, p.subtitle, () => choosePlace(p))));
    } else {
      out.push(msg(t('Γράψε το όνομα μιας στάσης, έναν κωδικό στάσης ή έναν τόπο.')));
    }
    // nearby stops, when the device already knows where it is (computed here: the location never leaves the device)
    const fix = locationService.current;
    const recent = new Set(rs.map((s) => s.code));
    const near = fix && inArea(fix) ? nearestStops(data.stops, fix, { limit: 4, maxMeters: 800 }).filter((x) => !recent.has(x.stop.code)) : [];
    if (near.length) {
      out.push(srHead(t('Κοντινές στάσεις')), ...near.map(({ stop: s, meters }) =>
        srRow(`sr-${n++}`, 'bus', s.displayName, [fmtDist(meters), ...lineBadges(s, 4)], () => chooseStop(s))));
    }
  } else {
    const stops = searchStops(data, q, 6);
    const found = places.q === q ? withoutShownStops(places.results, stops, 6) : [];
    const stopPart = () => { if (stops.length) out.push(srHead(t('Στάσεις')), ...stopRows(stops)); };
    const placePart = () => {
      if (found.length) out.push(srHead(t('Τόποι')), ...found.map((p) => srRow(`sr-${n++}`, p.kind === 'stop' ? 'bus' : 'pin', p.name, p.subtitle, () => choosePlace(p))));
    };
    // TEL-161: a place named like the query goes above stops that only look like it; a stop whose name
    // starts with the query (or its code) keeps the top.
    const k = stopKey(q);
    const stopFirst = !found[0]?.exact || stops.some((s) => s.code === q || s.key.startsWith(k));
    if (stopFirst) { stopPart(); placePart(); } else { placePart(); stopPart(); }
    if (places.q === q && places.loading) out.push(msg(t('Αναζήτηση τόπων…')));
    else if (places.q === q && places.failed && !found.length) out.push(msg(t('Δεν ήταν δυνατή η αναζήτηση τόπων.')));
    else if (!stops.length && !found.length) out.push(msg(t('Κανένα αποτέλεσμα')));
    const count = stops.length + found.length;
    if (count) say = [tn(count, '{n} αποτέλεσμα', '{n} αποτελέσματα'), say].filter(Boolean).join('. ');
  }
  searchList.replaceChildren(...out);
  sayStatus(say);
  setActive(Math.min(prev, rows.length - 1));
}
function setActive(i) {
  rows[activeIdx]?.row.setAttribute('aria-selected', 'false');
  activeIdx = i;
  const r = rows[i];
  if (r) {
    r.row.setAttribute('aria-selected', 'true');
    searchInput.setAttribute('aria-activedescendant', r.row.id);
    r.row.scrollIntoView({ block: 'nearest' });
  } else {
    searchInput.removeAttribute('aria-activedescendant');
  }
}
function schedulePlaces(q) {
  clearTimeout(placeTimer);
  placeCtl?.abort();
  if (q.length < 2) { places = { q, loading: false, results: [], failed: false }; return; }
  const near = locationService.current ? { lat: locationService.current.lat, lng: locationService.current.lng } : map.getCenter();
  const mine = (places = { q, loading: true, results: [], failed: false });
  // our own streets show at once; Photon's places join them when they arrive
  instantPlaces(q, { near, data }).then((own) => { if (places === mine && own.length) { mine.results = own; renderSearch(true); } });
  placeTimer = setTimeout(async () => {
    const ctl = (placeCtl = new AbortController());
    try {
      const results = await searchPlaces(q, { near, signal: ctl.signal, data });
      if (ctl.signal.aborted) return;
      places = { q, loading: false, results: results || [], failed: !!results?.offline };
    } catch (err) {
      if (ctl.signal.aborted || err?.name === 'AbortError') return;
      places = { q, loading: false, results: [], failed: true };
    }
    if (searchInput.value.trim() === q) renderSearch(true);
  }, 350);
}

searchInput.addEventListener('focus', openSearch);
searchInput.addEventListener('input', () => {
  const q = searchInput.value.trim();
  searchClear.hidden = !searchInput.value;
  openSearch();
  schedulePlaces(q);
  renderSearch();
});
searchInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!rows.length) return;
    const d = e.key === 'ArrowDown' ? 1 : -1;
    setActive((activeIdx + d + rows.length) % rows.length);
  } else if (e.key === 'Enter') {
    e.preventDefault();
    (rows[activeIdx] || rows[0])?.choose();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    closeSearch(true, true);
  }
});
searchClear.addEventListener('click', () => {
  searchInput.value = '';
  searchClear.hidden = true;
  clearTimeout(placeTimer);
  placeCtl?.abort();
  places = { q: '', loading: false, results: [], failed: false };
  renderSearch();
  searchInput.focus();
});
$('searchbar').addEventListener('click', (e) => { if (!e.target.closest('button')) searchInput.focus(); });

// The keyboard and the sheet (iOS): focusing the field while the sheet is low makes Safari pan the whole page to keep
// the field above the keyboard, and the pan stays once the sheet has gone up (Kostas, TEL-223). So a tap on the field
// while the sheet is not up opens the keyboard on a hidden field at the top (it must open inside the tap), takes the
// sheet up, then hands the focus to the real field, which is at the top by then, so Safari has nothing to pan.
// --kb (the keyboard's height) keeps the last results above the keyboard. No window.scrollTo() here: scrolling the page
// while the keyboard is open shifts where iOS thinks fixed elements are, and taps on ✕ and ☰ then miss (Kostas, TEL-223).
const kbProxy = h('input', { class: 'kb-proxy', type: 'text', tabindex: '-1', 'aria-hidden': 'true' });
document.body.append(kbProxy);
let kbHandoff = 0;
let tapY = null;
searchInput.addEventListener('touchstart', (e) => { tapY = e.touches.length === 1 ? e.touches[0].clientY : null; }, { passive: true });
searchInput.addEventListener('touchmove', (e) => { if (tapY != null && Math.abs(e.touches[0].clientY - tapY) > 6) tapY = null; }, { passive: true });
searchInput.addEventListener('touchend', (e) => {
  const tap = tapY != null;
  tapY = null;
  if (!tap || searchOpen || document.activeElement === searchInput || sheet.state === 'full' || desktopMQ.matches) return;
  e.preventDefault(); // no native focus, so no pan
  kbProxy.focus({ preventScroll: true });
  openSearch();
  handFocus();
});
// The real field takes the focus only once it has stopped moving: a slow phone (the first open, while the map loads)
// draws the sheet's way up slower than its 0.3 s, and Safari pans the page for a field that is still low (TEL-497).
// Letters typed meanwhile went to the hidden field: they are kept.
function handFocus() {
  const start = performance.now();
  let last = NaN;
  let still = 0;
  const step = () => {
    if (!searchOpen) return;
    const { top } = searchInput.getBoundingClientRect();
    still = Math.abs(top - last) < 0.5 ? still + 1 : 0;
    last = top;
    const ms = performance.now() - start;
    if ((ms < 320 || still < 2) && ms < 2500) { kbHandoff = requestAnimationFrame(step); return; }
    const typed = kbProxy.value;
    kbProxy.value = '';
    searchInput.focus({ preventScroll: true });
    if (typed && !searchInput.value) { searchInput.value = typed; searchInput.dispatchEvent(new Event('input')); }
  };
  cancelAnimationFrame(kbHandoff);
  kbHandoff = requestAnimationFrame(step);
}
const vv = window.visualViewport;
if (vv) {
  const onViewport = () => {
    const kb = Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
    document.documentElement.style.setProperty('--kb', `${kb}px`);
  };
  vv.addEventListener('resize', onViewport);
  vv.addEventListener('scroll', onViewport);
}
// A tap on ☰ or the search's ✕ acts on touchend itself, not on the click iOS makes from it: with the keyboard open
// that click is lost (Kostas, TEL-223), and preventDefault() there also stops the click, so it runs once. pointerdown
// keeps the field focused until then; a drag that starts on the button does nothing. Mouse and keyboard use click
// (detail 0 = from the keyboard).
function onTap(btn, fn) {
  let down = null;
  btn.addEventListener('pointerdown', (e) => { if (searchOpen) e.preventDefault(); });
  btn.addEventListener('touchstart', (e) => { const p = e.touches[0]; down = e.touches.length === 1 ? { x: p.clientX, y: p.clientY } : null; }, { passive: true });
  btn.addEventListener('touchend', (e) => {
    const p = e.changedTouches[0];
    const tap = down && p && Math.hypot(p.clientX - down.x, p.clientY - down.y) < 10;
    down = null;
    if (!tap) return;
    if (e.cancelable) e.preventDefault();
    fn(false);
  });
  btn.addEventListener('click', (e) => fn(e.detail === 0));
}
// ☰ stays the menu while searching (the search closes with its own ✕): it ends the search, then opens the menu
onTap(menuBtn, (fromKeys) => {
  if (searchOpen) closeSearch(false, true);
  if (menuPop.hidden) { resetMenu(); menuPopover.open(); paintThemeRow(); } // open first: the row is measured for the lens once shown
  else menuPopover.close(fromKeys);
});
onTap($('search-close'), (fromKeys) => closeSearch(fromKeys, true));
// Keyboard focus leaving the search for another control closes it: the full-screen panel would hide that control
// (WCAG 2.4.11). A blur with nowhere to go (touch scroll of the results) keeps it open.
for (const el of [$('searchbar'), searchPanel]) {
  el.addEventListener('focusout', (e) => {
    const to = e.relatedTarget;
    if (searchOpen && to && !to.closest('#searchbar, #search-panel, #menu-btn')) closeSearch(false, true);
  });
}
// the results scroll with the sheet: scrolling them puts the keyboard away
$('sheet-body').addEventListener('scroll', () => { if (searchOpen && document.activeElement === searchInput && matchMedia('(pointer: coarse)').matches) searchInput.blur(); }, { passive: true });
document.addEventListener('pointerdown', (e) => {
  if (searchOpen && !e.target.closest('#searchbar, #search-panel, #menu-btn, #sheet-handle')) closeSearch(false, true);
}, true);

// ---------------------------------------------------------------- views owned by the shell
// Home (TEL-232, Apple Maps search mode): low = the search alone; mid = Places (round buttons), then the recents (the
// sheet ends 20% into the 2nd one: [data-mid-end]); up = the favourites with their next arrival live (js/home-view.js).
function mountHome(container, c) {
  const places = h('section', { class: 'home-section home-places' });
  const recents = h('div', { class: 'home-recents' });
  const favs = h('div', { class: 'home-favs' });
  container.replaceChildren(h('h1', { class: 'visually-hidden' }, title()), places, recents, favs);
  const views = [];
  const offs = [];
  let dead = false;
  const add = (p) => p.then((v) => { if (dead) v?.destroy?.(); else if (v) views.push(v); }).catch((err) => console.error('[home]', err));
  add(import('./home-view.js').then((m) => m.mountPlacesRow(places, c)));
  add(import('./home-view.js').then((m) => m.mountFavoritesLive(favs, c, stopRow)));

  const paint = () => paintRecents(places, recents);
  paint();
  offs.push(onChange(paint));

  return {
    destroy() {
      dead = true;
      offs.forEach((f) => f?.());
      views.forEach((v) => v?.destroy?.());
    },
  };
}

// Recents: stops, then places. The first row whole, the second one 20% into it, is where mid ends.
function paintRecents(places, recents) {
  const rows = [...recentStops(5).map((s) => stopRow(s)), ...recentPlaces(3).map(placeRow)];
  delete places.dataset.midEnd;
  if (rows.length) rows[Math.min(1, rows.length - 1)].dataset.midEnd = rows.length > 1 ? '0.2' : '1';
  else places.dataset.midEnd = '1'; // no recents: mid ends under the places
  recents.replaceChildren(...(rows.length ? [h('section', { class: 'home-section' }, h('h2', {}, t('Πρόσφατα')), h('div', { class: 'list' }, rows))] : []));
}

// TEL-359: pulling Settings or Report below 65% shows the menu under the finger. It is a still copy: search, Places and
// Recents (all that mid shows), no favourites, so no bus data and no timers, and nothing in it can be tapped or focused.
let leaveMenu = null;
let homeParts = null; // js/home-view.js, loaded when Settings or Report opens, so a flick can show the copy at once
function dropLeaveMenu() {
  if (!leaveMenu) return;
  leaveMenu.places?.destroy?.();
  leaveMenu.el?.remove();
  leaveMenu.ghost?.remove();
  leaveMenu = null;
  sheet.setLeaveMenu(null);
  sheet.el.classList.remove('leave-swap');
}
// TEL-372: `low` = the swipe from Favourites to low: the copy is only the search bar, all that home shows at low
function showLeaveMenu(low = false) {
  if (leaveMenu || (!low && !homeParts) || reduceMotion.matches || !document.documentElement.classList.contains('glass')) return;
  const me = leaveMenu = { el: null, places: null, ghost: null };
  const search = searchbarEl.cloneNode(true);
  [search, ...search.querySelectorAll('[id]')].forEach((n) => n.removeAttribute('id'));
  // it keeps `hidden` (css/glass.css still draws it): a visible search bar anywhere in the sheet changes the sheet's layout
  search.hidden = true;
  search.removeAttribute('role');
  const input = search.querySelector('input');
  if (input) input.value = '';
  if (low) {
    me.el = h('div', { class: 'leave-menu', 'aria-hidden': 'true' }, search);
    me.el.inert = true;
    sheet.el.append(me.el);
    sheet.setLeaveMenu(null);
    return;
  }
  const places = h('section', { class: 'home-section home-places' });
  const recents = h('div', { class: 'home-recents' });
  me.places = homeParts.mountPlacesRow(places);
  paintRecents(places, recents);
  me.el = h('div', { class: 'leave-menu', 'aria-hidden': 'true' }, search, h('div', { class: 'sheet-content' }, places, recents));
  me.el.inert = true;
  sheet.el.append(me.el);
  sheet.setLeaveMenu(me.el);
}

// Favourites (TEL-250, UI-PROTOCOL U2–U5): the kit's .card-head (css/ui-kit.css), placed in app.css (fav-head):
// an empty slot · the title, 17 px, centred · ✕. The title is short and fixed, so it is not shrunk to fit. Halfway from
// mid to up it moves to its own row, 24 px, in a short blur (U4, U10); towards up it grows as a transform (U8).
function mountFavorites(container, c) {
  const body = h('div');
  const title = h('h1', { class: 'fav-title card-title' }, t('Αγαπημένες στάσεις'));
  const label = t('Κλείσιμο');
  const closeBtn = h('a', { class: 'btn round g-circle', href: cityHash('#/'), 'aria-label': label, title: label }, icon('close'));
  // the low marker is out of the grid (absolute) and before ✕, which the kit keeps right as the :last-child
  const head = h('header', { class: 'fav-head card-head' }, h('span', { 'aria-hidden': 'true' }), title,
    h('span', { class: 'fav-peek-end', 'aria-hidden': 'true', 'data-peek-end': '' }), closeBtn); // low ends under it (js/sheet.js)
  container.replaceChildren(h('div', { class: 'fav-view sheet-inset' }, head, body));
  const sheetEl = document.getElementById('sheet');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const setUp = (on) => {
    if (head.classList.contains('is-up') === on) return;
    head.classList.toggle('is-up', on);
    if (!reduceMotion.matches) title.animate([{ filter: 'blur(3px)' }, { filter: 'blur(0)' }], { duration: 180, easing: 'ease-out' });
  };
  // as js/bus-view.js: up while the sheet is full or dragged past halfway from mid to up; nothing runs per frame
  const upRow = () => !!sheetEl && (sheetEl.dataset.state === 'full' || sheetEl.classList.contains('dragging'))
    && (parseFloat(sheetEl.style.getPropertyValue('--sheet-t')) || 0) > 1.5;
  const onUpper = () => setUp(upRow());
  const onLeaveUp = () => setUp(false);
  const mo = new MutationObserver(onUpper);
  if (sheetEl) {
    mo.observe(sheetEl, { attributes: true, attributeFilter: ['class', 'data-state'] });
    sheetEl.addEventListener('sheet:upper', onUpper);
    sheetEl.addEventListener('sheet:leave-full', onLeaveUp);
  }
  setUp(upRow());
  const paint = () => {
    const favs = getFavorites().map((code) => data.stopByCode.get(String(code))).filter(Boolean);
    body.replaceChildren(favs.length
      ? h('div', { class: 'list' }, favs.map((s) => stopRow(s)))
      : h('p', { class: 'hint' }, t('Δεν έχεις αγαπημένες στάσεις ακόμα. Άνοιξε μια στάση και πάτα το αστέρι για να την προσθέσεις.')));
  };
  paint();
  const off = onChange(paint);
  return {
    destroy() {
      off?.();
      mo.disconnect();
      sheetEl?.removeEventListener('sheet:upper', onUpper);
      sheetEl?.removeEventListener('sheet:leave-full', onLeaveUp);
    },
  };
}

function mountPin(container, c, p) {
  const fix = locationService.current;
  const near = nearestStops(data.stops, p, { limit: 5, maxMeters: 1500 });
  const sub = [`${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`];
  if (fix) sub.push(t('{d} από εσένα', { d: fmtDist(haversine(fix, p)) }));
  // TEL-339 (UI-PROTOCOL U2–U5, U19): the shared card header (js/ui.js cardHead), ✕ goes home as before.
  const head = cardHead({ title: pinName(), closeLabel: t('Κλείσιμο'), onClose: () => c.navigate('#/') });
  container.replaceChildren(h('div', { class: 'sheet-inset' }, head.el,
    h('p', { class: 'hint' }, sub.join(' · ')),
    h('section', { class: 'home-section' },
      h('h2', {}, t('Κοντινές στάσεις')),
      near.length ? h('div', { class: 'list' }, near.map((n) => stopRow(n.stop, n.meters)))
        : h('p', { class: 'hint' }, t('Δεν υπάρχει στάση σε απόσταση 1,5 χλμ από αυτό το σημείο.')))));
  c.map.setMarkers('pin', [{ ...p, kind: 'pin' }]);
  return { destroy() { head.destroy(); c.map.clearMarkers('pin'); } };
}

// A stop code that is not in the data (TEL-339): the shared card header with ✕ home, nothing else.
function mountNotFound(container, c) {
  const head = cardHead({ title: t('Η στάση δεν βρέθηκε'), closeLabel: t('Κλείσιμο'), onClose: () => c.navigate('#/') });
  container.replaceChildren(h('div', { class: 'sheet-inset' }, head.el));
  return { destroy() { head.destroy(); } };
}

// ---------------------------------------------------------------- trip (TEL-294)
// plan() is the only place that knows the start (your location). The start goes only to OSRM, through walk.js, as the
// end of a walking leg; the worker gets stop codes only. It is never put in the hash, history.state, the title, a toast,
// a log line, reportCtx or storage (CLAUDE.md rule 6).
const TRIP_WAIT_MS = 10000; // how long a trip waits for a first fix
const TRIP_KEEP_M = 50; // a new fix this close to the last start keeps the last start (the walk cache hits)
const HOME_NEAR_M = 200; // a destination this close to the saved home is home: no word about the way back
const NO_LOC = new Set(['denied', 'unavailable', 'insecure', 'timeout']);
let tripCtl = null; // the running plan() call; teardown() aborts it
let searchAfterRoute = false; // «Άλλος προορισμός»: open the search once home is on screen
const abortError = () => new DOMException('trip closed', 'AbortError');

// A fix, or null after TRIP_WAIT_MS, when the location cannot be had, or when the trip closes.
function waitTripFix(signal) {
  if (locationService.current) return Promise.resolve(locationService.current);
  if (NO_LOC.has(locationService.status) && locationService.status !== 'timeout') return Promise.resolve(null);
  return new Promise((resolve) => {
    let off = null;
    const done = (v) => { clearTimeout(timer); off?.(); signal.removeEventListener('abort', onAbort); resolve(v); };
    const onAbort = () => done(null);
    const timer = setTimeout(() => done(null), TRIP_WAIT_MS);
    signal.addEventListener('abort', onAbort);
    off = locationService.subscribe((fix, status) => { if (fix) done(fix); else if (NO_LOC.has(status)) done(null); });
  });
}

// dest = { lat, lng, name }; back = the city-relative hash of the stop or the place view.
function makeTripPlan(dest, back) {
  const walkCache = new Map();
  const prefer = new Map(); // the "sticky bus" of each itinerary
  const backs = new Map(); // the way back, one search per day and pair of places (TEL-512)
  let start = null;
  let shown = null; // which trip for now has live answers on screen: '' to the place, 'you' back; null: none
  return async function plan({ onUpdate, lessWalk = false, when = null, back: toYou = false } = {}) {
    tripCtl?.abort();
    const ctl = (tripCtl = new AbortController());
    const { signal } = ctl;
    let fix = locationService.current;
    if (!fix && DEMO) fix = city().center; // the demo start, no prompt
    if (!fix) {
      if (!NO_LOC.has(locationService.status) || locationService.status === 'timeout') locationService.start();
      fix = await waitTripFix(signal);
    }
    if (signal.aborted) throw abortError();
    if (!fix) {
      // the same words as the locate button: "not allowed" says where to switch it on, not "try again"
      const why = LOC_ERR[locationService.status];
      toast(why ? t(why) : t('Δεν βρέθηκε η τοποθεσία σου. Δοκίμασε ξανά.'));
      history.replaceState(null, '', cityHash(back)); // so the browser's Back does not loop into the trip
      route();
      throw abortError();
    }
    if (!start || haversine(start, fix) >= TRIP_KEEP_M) start = { lat: fix.lat, lng: fix.lng };
    const [{ planTrips, retime, FAR_WALK_M }, walk] = await Promise.all([import('./trip.js'), import('./walk.js')]);
    if (signal.aborted) throw abortError();
    const you = { lat: start.lat, lng: start.lng, name: null };
    const place = { lat: dest.lat, lng: dest.lng, name: dest.name };
    const [from, to] = toYou ? [place, you] : [you, place]; // toYou: ⇅ in the trip (TEL-506)
    const opts = {
      deps: { fetchLive: (code) => fetchLive(code), walkRoute: walk.walkRoute, walkEstimate: walk.walkEstimate, sleep: (ms) => new Promise((r) => { setTimeout(r, ms); }) },
      signal, walkCache, prefer, onUpdate, lessWalk,
    };
    const [tt, tools, { searchTrips }, tb, { getPlaces }] = await Promise.all([loadTimetable(), import('./timetable.js'), import('./trip-search.js'), import('./trip-back.js'), import('./places.js')]);
    if (signal.aborted) throw abortError();
    // «Τελευταίο για πίσω» (TEL-512): not on the way back itself, nor to your saved home. `find`: only at the end of a plan, the search is slow.
    const homePlace = getPlaces().find((p) => p.id === 'home');
    const sayBack = tt && (IS_DEV || tb.BACK_CHECKED) && !toYou && !(homePlace && haversine(homePlace, place) <= HOME_NEAR_M);
    const withBack = (res, find = false) => {
      for (const it of (sayBack && res.itineraries) || []) {
        if (it.kind === 'walk' || it.arriveAt == null) continue;
        const key = tb.backKey(it);
        if (find && !backs.has(key)) backs.set(key, tb.findBack(data, tt, it, { walk: walk.walkEstimate }));
        it.back = tb.backNote(backs.get(key), it);
      }
      return res;
    };
    opts.onUpdate = onUpdate && ((res) => onUpdate(withBack(res)));
    if (when) { // a chosen time (TEL-174): from the timetable, no live request
      shown = null;
      if (!tt) throw new Error('timetable missing');
      const res = await tools.planAt({ planTrips, retime, farWalkM: FAR_WALK_M }, data, tt, from, to, when, { ...opts, now: Date.now() });
      if (signal.aborted) throw abortError();
      return withBack(res, true);
    }
    const way = toYou ? 'you' : '';
    if (shown !== way) shown = null; // turned round (TEL-506): the screen is empty
    const res = await planTrips(data, from, to, { ...opts, refresh: shown != null, timetable: tt, paper: { ...tools, searchTrips } }); // tt null: only the live answers (TEL-511)
    shown = way;
    prefer.clear();
    for (const it of res.itineraries || []) {
      const key = it.legs?.find((l) => l.kind === 'bus')?.key;
      if (key) prefer.set(it.id, key);
    }
    return withBack(res, true);
  };
}

// Step by step, when the trip goes wrong (TEL-514): other routes to the same place. fromHere: from a point, off the bus.
// onBoard: from the bus the rider is on (js/trip-rescue.js). js/guide.js asks once per trouble, not on every position; the
// point goes nowhere but into the walking legs of OSRM, as in makeTripPlan.
function makeTripRescue(dest) {
  const walkCache = new Map();
  const place = { lat: dest.lat, lng: dest.lng, name: dest.name };
  const optsOf = async (lessWalk) => {
    const [walk, tt, tools, { searchTrips }] = await Promise.all([import('./walk.js'), loadTimetable(), import('./timetable.js'), import('./trip-search.js')]);
    return {
      deps: { fetchLive: (code) => fetchLive(code), walkRoute: walk.walkRoute, walkEstimate: walk.walkEstimate, sleep: (ms) => new Promise((r) => { setTimeout(r, ms); }) },
      walkCache, lessWalk, timetable: tt, paper: { ...tools, searchTrips },
    };
  };
  return {
    async fromHere(point, { lessWalk = false } = {}) {
      const [{ planTrips }, opts] = await Promise.all([import('./trip.js'), optsOf(lessWalk)]);
      return planTrips(data, { ...point, name: null }, place, { ...opts, refresh: true, bufferSec: 60 }); // on the way already: a minute is enough
    },
    async onBoard(bus, { lessWalk = false } = {}) {
      const [{ planOnBoard }, opts] = await Promise.all([import('./trip-rescue.js'), optsOf(lessWalk)]);
      return { itineraries: await planOnBoard(data, bus, place, opts) };
    },
  };
}

// «Άλλος προορισμός»: home with the search open. The hidden field takes the focus now, inside the tap, so the phone
// keyboard opens (as the search's touchend handler does); route() hands it to the real field.
function tripOtherDest() {
  kbProxy.focus({ preventScroll: true });
  searchAfterRoute = true;
  navigate('#/');
}

// ---------------------------------------------------------------- router
let view = null;
let routeToken = 0;
let nextSnap = null;
let leftUp = false;
let leftUpVelocity = 0; // px/s of the finger when it let go, so the spring to mid carries on from it // TEL-352: the route comes from a swipe down out of Settings or Report (the content swaps in a short blur, U10)
let currentHead = '';
// Where the user was before opening the report sheet: the screen name and a public stop/line code, never the query (no coordinates).
let reportCtx = { view: '', ref: '' };
let booted = false;
const SNAP = { '': 'half', stop: 'half', bus: 'half', favorites: 'half', pin: 'half', trip: 'half', settings: 'full', report: 'full', install: 'full', privacy: 'full', times: 'full', place: 'full' };
const UP_ONLY = ['settings', 'report', 'install', 'privacy', 'times']; // full-height pages

// Switching city (TEL-347) = load that city's data, then remember it, move the map and redraw the screen: no page reload.
// Stored items, reminders and the api memo are keyed by city, so they follow cityId(). The active city changes only after
// the data is in, so nothing mounted reads a half-switched state. If the data cannot load, the city stays as it was.
let switching = false;
// `to`: the screen it opens on the new city (Settings asks for itself, TEL-251); home by default.
async function switchCity(id, to = '#/') {
  if (!isCity(id) || id === cityId() || switching) return;
  switching = true;
  try {
    let next;
    try { next = await loadData(CITIES[id]); } catch (err) {
      console.error('[switch city]', err);
      toast(t('Δεν φορτώθηκαν τα δεδομένα στάσεων.'));
      return;
    }
    routeToken++; // drop anything still loading for the old city
    teardown();
    setActiveCity(id);
    setSetting('city', id);
    data = next;
    ctx.data = next;
    map.setCity(next.stops);
    try { history.replaceState(null, '', cityHash(to)); } catch { /* ignore */ }
    localizeChrome(); // the menu shows the city name
    await route();
  } finally { switching = false; }
}
function teardown() {
  try { view?.destroy?.(); } catch (err) { console.error('[view destroy]', err); }
  view = null;
  tripCtl?.abort();
  tripCtl = null;
  map.highlightStop(null);
  map.clearMarkers('pin');
}
async function route() {
  const token = ++routeToken;
  const wantSearch = searchAfterRoute;
  searchAfterRoute = false;
  const { city: hashCity, rel, parts, params } = parseHash(location.hash);
  // A link into the other city (pasted, shared, history): the page is per city, so remember it and reload on that hash.
  if (hashCity && hashCity !== cityId()) { setSetting('city', hashCity); location.reload(); return; }
  // Canonical form: prefix for every city but the default (an unprefixed hash means "this city" while running).
  const canon = formatHash(rel);
  if ((location.hash || '#/') !== canon) { try { history.replaceState(history.state, '', canon); } catch { /* ignore */ } }
  closeSearch();
  menuPopover.close(false);
  teardown();
  const head = parts[0] || '';
  const arg = parts[1];
  if (head !== 'stop' || String(arg) !== autoStop) autoStop = null;
  const cameFrom = currentHead;
  currentHead = SNAP[head] != null ? head : '';
  // TEL-168: a stop and its report are one step apart: the form comes in from the right and goes back there (DESIGN §3)
  const step = !booted || leftUp || reduceMotion.matches ? 0
    : cameFrom === 'stop' && currentHead === 'report' ? 1 : cameFrom === 'report' && currentHead === 'stop' ? -1 : 0;
  // the search is home's first row (TEL-223); the other views put their own header there, with a ✕ back home
  const topBefore = leftUp ? sheet.el.getBoundingClientRect().top : null;
  const oldBox = leftUp || step ? sheet.content.getBoundingClientRect() : null; // where the old content is, before the search bar pushes it
  searchbarEl.hidden = currentHead !== '';
  if (topBefore != null) sheet.keepTop(topBefore);
  if (currentHead !== 'report') reportCtx = { view: currentHead || 'home', ref: currentHead === 'stop' ? String(arg) : '' };
  if (SNAP[head] == null) history.replaceState(null, '', cityHash('#/'));
  const content = sheet.content;
  // TEL-352: leaving Settings or Report by a swipe: the old content stays a moment as a still copy that blurs and fades
  // out over the new one, which blurs in (a cross-fade through blur, U10), so the swap is never a cut
  // TEL-359: the menu's still copy is already showing: it stays over the real menu (hidden) until the sheet is at rest
  const swap = leftUp && currentHead === '' && !!leaveMenu?.el;
  if (swap) {
    // the old content stays too, in the same spot, and melts with --leave (css/glass.css), as it does under the finger
    const box = sheet.el.getBoundingClientRect();
    const ghost = content.cloneNode(true);
    ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    ghost.removeAttribute('id');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    Object.assign(ghost.style, { position: 'absolute', left: `${oldBox.left - box.left}px`, top: `${oldBox.top - box.top}px`, width: `${oldBox.width}px`, maxHeight: `${innerHeight}px`, overflow: 'hidden', pointerEvents: 'none' });
    sheet.el.append(ghost);
    leaveMenu.ghost = ghost;
    const m = leaveMenu;
    const done = () => { if (leaveMenu === m) dropLeaveMenu(); };
    sheet.el.classList.add('leave-swap');
    sheet.el.addEventListener('sheet:settle', done, { once: true });
    setTimeout(done, 900);
  } else dropLeaveMenu();
  if (leftUp && !swap && !reduceMotion.matches) {
    const host = content.offsetParent;
    if (host) {
      const ghost = content.cloneNode(true);
      ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
      ghost.removeAttribute('id');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.inert = true;
      Object.assign(ghost.style, { position: 'absolute', left: `${content.offsetLeft}px`, top: `${content.offsetTop}px`, width: `${content.offsetWidth}px`, pointerEvents: 'none' });
      host.append(ghost);
      ghost.animate([{ filter: 'blur(0)', opacity: 1 }, { filter: 'blur(10px)', opacity: 0 }], { duration: 260, easing: 'ease-out', fill: 'forwards' }).onfinish = () => ghost.remove();
    }
  }
  if (step) {
    const body = content.parentElement.getBoundingClientRect(); // the scroller: the old content leaves from where it was scrolled
    const ghost = content.cloneNode(true);
    ghost.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));
    ghost.removeAttribute('id');
    Object.assign(ghost.style, { position: 'absolute', left: `${oldBox.left - body.left}px`, top: `${oldBox.top - body.top}px`, width: `${oldBox.width}px` });
    const box = sheet.el.getBoundingClientRect();
    const clip = h('div', { 'aria-hidden': 'true' }, ghost);
    clip.inert = true;
    Object.assign(clip.style, { position: 'absolute', left: `${body.left - box.left}px`, top: `${body.top - box.top}px`, width: `${body.width}px`, height: `${body.height}px`, overflow: 'hidden', pointerEvents: 'none' });
    sheet.el.append(clip);
    ghost.animate([{ filter: 'blur(0)', opacity: 1, transform: 'none' }, { filter: 'blur(8px)', opacity: 0, transform: `translateX(${-28 * step}px)` }], { duration: 200, easing: 'ease-out', fill: 'forwards' }).onfinish = () => clip.remove();
    content.animate([{ filter: 'blur(8px)', opacity: 0, transform: `translateX(${44 * step}px)` }, { filter: 'blur(0)', opacity: 1, transform: 'none' }], { duration: 380, delay: 40, easing: 'cubic-bezier(.2, .8, .2, 1)', fill: 'backwards' });
  }
  content.replaceChildren();
  content.removeAttribute('aria-busy'); // set in index.html until the first view
  sheet.scrollToTop();
  if (leftUp && !swap && !reduceMotion.matches) content.animate([{ filter: 'blur(10px)', opacity: 0 }, { filter: 'blur(0)', opacity: 1 }], { duration: 320, delay: 120, easing: 'ease-out', fill: 'backwards' });
  const carry = leftUp ? leftUpVelocity : 0;
  leftUp = false;
  leftUpVelocity = 0;
  content.classList.remove('enter');
  if (!swap && !step && !reduceMotion.matches) { void content.offsetWidth; content.classList.add('enter'); }
  document.title = title();

  focusPt = null;
  routeSnap = true;
  sheet.setUpOnly(UP_ONLY.includes(currentHead)); // no low or mid: down from up goes home (TEL-352)
  sheet.setLowLeave(currentHead === 'favorites'); // a swipe from mid to low melts into home's search (TEL-372)
  if (UP_ONLY.includes(currentHead) && !homeParts) import('./home-view.js').then((m) => { homeParts = m; }).catch(() => {});
  sheet.snap(nextSnap || SNAP[currentHead], { animate: booted, velocity: carry });
  routeSnap = false;
  nextSnap = null;

  const mount = async (loader, build) => {
    try {
      const mod = await loader();
      if (token !== routeToken) return;
      const v = build(mod);
      if (token !== routeToken) { v?.destroy?.(); return; }
      view = v;
    } catch (err) {
      console.error('[view]', err);
      if (token === routeToken) content.replaceChildren(errorState(t('Δεν φορτώθηκε αυτή η οθόνη.'), () => route()));
    }
  };

  if (booted) updateHints(); // TEL-409, TEL-501: both cards show on home only
  switch (currentHead) {
    case 'stop': {
      const stop = data.stopByCode.get(String(arg));
      if (!stop) {
        view = mountNotFound(content, ctx);
        break;
      }
      document.title = `${stop.displayName} · ${title()}`;
      const auto = autoStop === stop.code;
      if (!auto) noteStop(stop);
      map.highlightStop(stop.code, { still: auto && !booted }); // the boot logo lands on it (TEL-365)
      map.flyTo(stop, 17, { instant: auto && !booted });
      focusPt = stop;
      await mount(() => import('./arrivals-view.js'), (m) => m.mountStop(content, ctx, { code: stop.code, auto }));
      break;
    }
    case 'bus':
      document.title = `${t('Διαδρομή οχήματος')} · ${title()}`;
      await mount(() => import('./bus-view.js'), (m) => m.mountBus(content, ctx, { vehicleCode: String(arg), route: params.route || undefined, stop: params.stop || undefined }));
      break;
    case 'settings':
      document.title = `${t('Ρυθμίσεις')} · ${title()}`;
      await mount(() => import('./settings-view.js'), (m) => m.mountSettings(content, ctx, { section: params.section || undefined }));
      break;
    case 'report':
      document.title = `${t('Αναφορά προβλήματος')} · ${title()}`;
      await mount(() => import('./report-view.js'), (m) => m.mountReport(content, ctx, { context: reportCtx, kind: params.kind, kinds: REPORT_KINDS }));
      break;
    case 'install': // TEL-409: how to add the app to the home screen
      document.title = `${t('Εγκατάσταση εφαρμογής')} · ${title()}`;
      await mount(() => import('./install-view.js'), (m) => m.mountInstall(content, ctx));
      break;
    case 'privacy': // TEL-468: what happens to the user's data
      document.title = `${t('Απόρρητο και όροι')} · ${title()}`;
      await mount(() => import('./privacy-view.js'), (m) => m.mountPrivacy(content, ctx));
      break;
    case 'times': { // TEL-450: the operator's whole timetable, or one line's day
      if (!hasTimetable()) { ctx.navigate('#/'); break; }
      document.title = `${t('Δρομολόγια')} · ${title()}`;
      const tt = await loadTimetable();
      if (token !== routeToken) return;
      const day = params.day || null;
      await mount(() => Promise.all([import('./times-view.js'), import('./line-times.js')]), ([m, { findLine }]) => (arg && findLine(arg)
        ? m.mountLineTimes(content, ctx, { tt, code: String(arg), day }) : m.mountTimes(content, ctx, { tt, day })));
      break;
    }
    case 'place': // TEL-239: set Σπίτι, Δουλειά or a new place in the sheet
      document.title = `${t('Μέρη')} · ${title()}`;
      await mount(() => import('./place-view.js'), (m) => m.mountPlace(content, ctx, { id: String(params.id || 'new') }));
      break;
    case 'favorites':
      document.title = `${t('Αγαπημένες στάσεις')} · ${title()}`;
      view = mountFavorites(content, ctx);
      break;
    case 'pin': {
      const p = parsePt(`${params.lat},${params.lng}`);
      if (!p) { ctx.navigate('#/'); break; }
      document.title = `${pinName()} · ${title()}`;
      view = mountPin(content, ctx, p);
      map.flyTo(p, 17);
      focusPt = p;
      break;
    }
    case 'trip': {
      let dest, back, leave;
      if (params.stop != null) {
        const stop = data.stopByCode.get(String(params.stop));
        if (!stop) {
          view = mountNotFound(content, ctx);
          break;
        }
        dest = { lat: stop.lat, lng: stop.lng, name: stop.displayName };
        back = `#/stop/${encodeURIComponent(stop.code)}`;
        map.highlightStop(stop.code);
      } else {
        const p = parsePt(`${params.lat},${params.lng}`);
        if (!p) { ctx.navigate('#/'); break; }
        dest = { ...p, name: String(params.name || '').trim().slice(0, 80) || pinName() };
        back = `#/pin?lat=${p.lat.toFixed(5)}&lng=${p.lng.toFixed(5)}`;
        if (params.from === 'home') leave = '#/'; // from a saved place on the home (TEL-505); without a location it still shows the stops there
        map.setMarkers('pin', [{ ...p, kind: 'pin' }]); // teardown() clears it
      }
      document.title = `${t('Διαδρομή')} · ${title()}`;
      // once; focusPt stays null until TEL-295 fits the whole trip. Framing you and the destination now means the route
      // fit later is a small glide, not a jump to the pin and back out (TEL-178).
      map.setFocus([]); // the other stops step back now; the trip's own come with it (js/trip-map.js)
      if (lastFix && inArea(lastFix)) map.fitTo([lastFix, dest], { maxZoom: 16 }); else map.flyTo(dest, 15);
      const plan = makeTripPlan(dest, back);
      const lineFor = (code) => data.lineByCode.get(String(code));
      await mount(() => import('./trip-view.js'), (m) => m.mountTrip(content, ctx, {
        lessWalk: !!getSettings().lessWalk, onLessWalk: (on) => setSetting('lessWalk', on),
        dest: dest.name, plan, rescue: makeTripRescue(dest), lineFor, timetable: loadTimetable(), onBack: () => navigate(leave || back), onOtherDest: tripOtherDest,
      }));
      break;
    }
    default:
      view = mountHome(content, ctx);
  }
  if (wantSearch && currentHead === '' && token === routeToken) {
    openSearch();
    handFocus();
    return;
  }
  if (booted && (document.activeElement === document.body || !document.activeElement)) sheet.body.focus({ preventScroll: true });
}

function navigate(hash, opts = {}) {
  nextSnap = opts.snap || null;
  hash = cityHash(hash); // views pass city-relative hashes
  const cur = location.hash === '#' || !location.hash ? '#/' : location.hash;
  if (cur === hash) route();
  else location.hash = hash;
}

// ---------------------------------------------------------------- map events
function onStopClick(code) { navigate(`#/stop/${encodeURIComponent(code)}`); }
async function onStopHold(code) {
  const stop = data?.stopByCode.get(code);
  if (!stop) return;
  const [{ openStopMenu }, picture] = await Promise.all([import('./stop-menu.js'), map.stopPicture(code, Math.min(300, innerWidth - 32), 150)]);
  const lines = stop.lineCodes.map((c) => data.lineByCode.get(c)).filter(Boolean);
  openStopMenu({ stop, lines, at: picture?.screen ?? { x: innerWidth / 2, y: innerHeight / 3 }, picture, onDirections: () => navigate(tripHash({ stopCode: code })) });
}
// A tapped live bus marker (carries vehicleCode + routeCode + stopCode): open its route and timeline.
function onVehicleClick(v) {
  if (!v || !v.vehicleCode || !v.routeCode) return;
  navigate(`#/bus/${encodeURIComponent(v.vehicleCode)}?route=${encodeURIComponent(v.routeCode)}${v.stopCode ? `&stop=${encodeURIComponent(v.stopCode)}` : ''}`);
}
function onMapClick() {
  if (currentHead === 'stop' || currentHead === 'pin') navigate('#/', { snap: 'peek' });
  else if (currentHead === '' && sheet.state !== 'peek') sheet.snap('peek');
}
function onLongPress(p) {
  if (!inArea(p)) toast(t('Το σημείο είναι εκτός της περιοχής: {city}.', { city: cityName(city(), lang()) }));
  navigate(`#/pin?lat=${p.lat.toFixed(5)}&lng=${p.lng.toFixed(5)}`);
}

// ---------------------------------------------------------------- boot
function enterNoMap(reason) {
  appEl.classList.add('no-map');
  sheet.setFixed(true);
  const note = $('map-note');
  note.textContent = reason === 'script'
    ? t('Δεν φορτώθηκε ο χάρτης (έλεγξε τη σύνδεσή σου). Η εφαρμογή λειτουργεί ως λίστα.')
    : t('Ο χάρτης δεν είναι διαθέσιμος σε αυτή τη συσκευή. Η εφαρμογή λειτουργεί ως λίστα.');
  note.hidden = false;
}

// Static Greek in index.html is the fallback; this (re)applies the current language.
function localizeChrome() {
  searchInput.placeholder = t('Πού πάμε;');
  searchInput.setAttribute('aria-label', t('Αναζήτηση στάσης ή τόπου'));
  searchClear.setAttribute('aria-label', t('Καθαρισμός αναζήτησης'));
  searchList.setAttribute('aria-label', t('Αποτελέσματα αναζήτησης'));
  menuBtn.setAttribute('aria-label', t('Μενού'));
  $('search-close').setAttribute('aria-label', t('Κλείσιμο αναζήτησης'));
  northBtn.setAttribute('aria-label', t('Επαναφορά βορρά'));
  northBtn.title = t('Επαναφορά βορρά');
  $('sheet').setAttribute('aria-label', t('Πληροφορίες'));
  $('demo-tag').title = IS_DEV ? t('Εργαλεία dev') : t('Δεδομένα επίδειξης');
  paintLocLabel();
  buildMenu();
}

function buildChrome() {
  menuBtn.append(icon('menu'));
  searchClear.append(icon('close'));
  $('search-close').append(icon('close'));
  northBtn.append(icon('compass'));
  locateBtn.append(icon('locate'));
  menuPopover = makePopover(menuBtn, menuPop);
  pressable(menuBtn);
  localizeChrome();
  if (IS_DEV) mountDevBadge($('demo-tag')); // TEL-455: the dev version (docs/CI-AND-DEPLOY.md section 14)
  else if (DEMO) $('demo-tag').hidden = false;
}

// ---------------------------------------------------------------- the stop a cold start opens (TEL-365)
const START_WAIT_MS = 1000; // from the first frame of the boot screen: a fix later than this does not move anything

// A fix, or null at `until` or when none can be had. `started`: autoStart's answer (no prompt is ever shown here).
async function waitStartFix(started, until) {
  const left = () => Math.max(0, until - performance.now());
  const on = await Promise.race([started, new Promise((r) => { setTimeout(r, left(), false); })]);
  if (locationService.current) return locationService.current;
  if (!on || !left()) return null;
  return new Promise((resolve) => {
    let off = null;
    const done = (v) => { clearTimeout(timer); off?.(); resolve(v); };
    const timer = setTimeout(() => done(null), left());
    off = locationService.subscribe((fix, status) => { if (fix) done(fix); else if (NO_LOC.has(status)) done(null); });
  });
}

// Only under the boot screen, on home: picks the stop on the device and points the first route at it (CLAUDE.md rule 6).
async function chooseStartStop(started) {
  const B = globalThis.__boot;
  if (!pickingStart) return;
  const fix = await waitStartFix(started, B.t0 + START_WAIT_MS);
  pickingStart = false;
  const code = pickStartStop({
    fix, favorites: getFavorites(), recents: recentStops(1).map((s) => s.code), stops: data.stops, stopByCode: data.stopByCode,
  });
  if (!code) { onLocation(locationService.current, locationService.status); return; }
  firstFixHandled = true; // a late fix does not pull the map off the stop
  autoStop = code;
  history.replaceState(null, '', cityHash(`#/stop/${encodeURIComponent(code)}`));
  // Framed again now that the sheet has its real height, so nothing moves after the logo has landed.
  const stop = data.stopByCode.get(code);
  bootScreen.landOn(() => { map.flyTo(stop, 17, { instant: true }); return map.selectedPin?.(); });
}

async function boot() {
  sheet = createSheet($('sheet'), { onSnap, onMove, follow: [$('menu-btn')] });
  // Settings and Report are "up only": a swipe down (or a tap on the handle) from up opens home at mid in one move
  // (a report opened from a stop goes back to that stop instead, TEL-168: no home copy under the finger)
  const reportStop = () => (currentHead === 'report' && reportCtx.view === 'stop' ? reportCtx.ref : '');
  $('sheet').addEventListener('sheet:leave-menu', (e) => { if (e.detail?.open && reportStop()) return; if (e.detail?.open) showLeaveMenu(!!e.detail.low); else dropLeaveMenu(); });
  $('sheet').addEventListener('sheet:leave', (e) => { e.preventDefault(); const low = !!e.detail?.low; const stop = reportStop(); if (!stop) showLeaveMenu(low); leftUp = true; leftUpVelocity = e.detail?.velocity || 0; navigate(stop ? `#/stop/${encodeURIComponent(stop)}` : '#/', { snap: low ? 'peek' : 'half' }); });
  buildChrome();
  // TEL-42: the map is built after the first view (map.start() below); until then its calls wait in order.
  map = createMapLater($('map'), { theme: resolveTheme(), attribInto: $('map-attrib'), avoid: { top: ['#menu-btn', '#offline-pill'], right: ['#fabs-bottom'] }, onStopClick, onStopHold, onVehicleClick, onMapClick, onLongPress, onUserMove, onBearing, onFail: enterNoMap });
  applyTheme();
  setLocMode('idle');
  // Before the data, so a slow network does not eat the time the start stop waits for a fix (TEL-365).
  const locStarted = locationService.autoStart?.(); // only if permission is already granted: no prompt on load

  try {
    data = await loadData();
  } catch (err) {
    console.error('[data]', err);
    sheet.content.replaceChildren(errorState(t('Δεν φορτώθηκαν τα δεδομένα στάσεων.'), () => location.reload()));
    sheet.content.removeAttribute('aria-busy');
    bootScreen.finish();
    return;
  }
  map.setStops(data.stops);
  ctx = {
    data, map, location: locationService, navigate,
    sheet: { snap: (to) => sheet.snap(to), get state() { return sheet.state; } },
    toast, switchCity,
  };

  if (new URLSearchParams(location.search).has('debug')) window.__app = { map, sheet, ctx, data };
  locationService.subscribe(onLocation);
  onLocation(locationService.current, locationService.status);

  window.addEventListener('hashchange', () => route());
  onLangChange(() => { localizeChrome(); route(); });
  // Opened before the home view mounts, so the home's "first time here?" card already sees the flags the setup sets.
  let setupClosed = null;
  // The setup sets its flags now and opens once the boot screen starts to leave (TEL-255).
  try { setupClosed = (await setupP)?.maybeSetup({ bootHome, ctx, after: bootScreen.leaving }) ?? null; } catch (err) { console.error('[setup]', err); }
  if (setupClosed) { pickingStart = false; onLocation(locationService.current, locationService.status); }
  else await chooseStartStop(locStarted);
  await route();
  booted = true;
  bootScreen.finish();
  // TEL-42: the list is on screen; now the map (its script, 785 KB, was the slowest part of the first view).
  requestAnimationFrame(() => setTimeout(() => map.start(), 0));
  // One-time thank-you for the testers, only when opened as an installed app (or with ?welcome to preview). Never blocks boot.
  // After the first-run setup, when both apply (first launch of the installed app), and never under the boot screen.
  // Then the cards over the map: the question about the counts not in the session of the setup (a city picked there
  // reloads the page, so it is remembered for the session) nor with the thank-you.
  const first = firstSession(!!setupClosed);
  Promise.resolve(setupClosed).then(() => bootScreen.leaving)
    .then(() => import('./welcome.js').then((m) => m.maybeWelcome()).catch(() => {}))
    .then((welcome) => { statsAsk.arm({ first: first || !!welcome }); updateHints(); }).catch(() => {});
  // Anonymous daily open/install count (CLAUDE.md rule 4): off the boot path, silent on failure.
  import('./usage.js').then((m) => m.reportUsage()).catch(() => {});
  // «Update the app» when this app is older than the worker's minApp (TEL-286): off the boot path, silent on failure.
  import('./app-update.js').then((m) => m.checkAppVersion()).catch(() => {});

  if ('serviceWorker' in navigator) {
    const reg = () => navigator.serviceWorker.register('sw.js').catch(() => {});
    if (document.readyState === 'complete') reg(); else window.addEventListener('load', reg, { once: true });
  }
}

boot().catch((err) => {
  console.error('[boot]', err);
  sheet?.content.replaceChildren(errorState(t('Κάτι πήγε στραβά.'), () => location.reload()));
  sheet?.content.removeAttribute('aria-busy');
  bootScreen.finish();
});
