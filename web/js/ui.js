// Shared DOM helpers (owner: shell). Signatures are a contract, see docs/FRONTEND.md, section 3.
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat(Infinity).filter((x) => x != null && x !== false));
  return el;
}

// ---- icons: 24x24 grid, stroke icons (Lucide-style geometry) unless marked fill ----
const ICONS = {
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  back: '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
  close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  locate: '<circle cx="12" cy="12" r="7"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  'locate-fixed': '<circle cx="12" cy="12" r="7"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/><circle cx="12" cy="12" r="2.6" fill="currentColor"/>',
  compass: '<path d="M12 2.5 4.5 20.2c-.2.5.4 1 .9.7L12 17l6.6 3.9c.5.3 1.1-.2.9-.7z" fill="currentColor"/>',
  star: '<path d="m12 2.8 2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3.1-5.8 3.1 1.1-6.5L2.6 9.6l6.5-.9z"/>',
  'star-on': '<path d="m12 2.8 2.9 5.9 6.5.9-4.7 4.6 1.1 6.5-5.8-3.1-5.8 3.1 1.1-6.5L2.6 9.6l6.5-.9z" fill="currentColor"/>',
  share: '<path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7"/><path d="m16 6-4-4-4 4"/><path d="M12 2v13"/>',
  walk: '<path fill="currentColor" stroke="none" d="M13.5 5.5c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zM9.8 8.9 7 23h2.1l1.8-8 2.1 2v6h2v-7.5l-2.1-2 .6-3C14.8 12 16.8 13 19 13v-2c-1.9 0-3.5-1-4.3-2.4l-1-1.6c-.4-.6-1-1-1.7-1-.3 0-.5.1-.8.1L6 8.3V13h2V9.6z"/>',
  bus: '<path d="M8 6v6"/><path d="M15 6v6"/><path d="M2 12h19.6"/><path d="M18 18h3s.5-1.7.8-2.8c.1-.4.2-.8.2-1.2 0-.4-.1-.8-.2-1.2l-1.4-5C20.1 6.8 19.1 6 18 6H4a2 2 0 0 0-2 2v10h3"/><circle cx="7" cy="18" r="2"/><path d="M9 18h5"/><circle cx="16" cy="18" r="2"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  live: '<path d="M4.9 19.1C1 15.2 1 8.8 4.9 4.9"/><path d="M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5"/><circle cx="12" cy="12" r="2" fill="currentColor"/><path d="M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5"/><path d="M19.1 4.9C23 8.8 23 15.1 19.1 19"/>',
  route: '<circle cx="6" cy="19" r="3"/><path d="M9 19h8.5a3.5 3.5 0 0 0 0-7h-11a3.5 3.5 0 0 1 0-7H15"/><circle cx="18" cy="5" r="3"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7z"/><path d="m2 12 10 5 10-5"/><path d="m2 17 10 5 10-5"/>',
  menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
  swap: '<path d="m21 16-4 4-4-4"/><path d="M17 20V4"/><path d="m3 8 4-4 4 4"/><path d="M7 4v16"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  chart: '<path d="M5 20v-6"/><path d="M12 20V4"/><path d="M19 20v-10"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4M12 8h.01"/>',
  chevron: '<path d="m9 18 6-6-6-6"/>',
  // extras used by the shell (and free for other modules)
  'chevron-left': '<path d="m15 18-6-6 6-6"/>',
  bulb: '<path d="M9 18h6M10 22h4"/><path d="M12 2a7 7 0 0 0-4 12.7V17h8v-2.3A7 7 0 0 0 12 2z"/>',
  dots: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  'chevron-down': '<path d="m6 9 6 6 6-6"/>',
  'chevron-up': '<path d="m18 15-6-6-6 6"/>',
  'arrow-right': '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  me: '<circle cx="12" cy="7" r="3.2"/><path d="M6 21c0-4 2.5-7 6-7s6 3 6 7"/>',
  flag: '<path d="M6 21V4h11l-2 4 2 4H6"/>',
  pin: '<path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0z"/><circle cx="12" cy="10" r="3"/>',
  home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  shield: '<path d="M12 3 5 6v5c0 4.6 2.9 8.2 7 10 4.1-1.8 7-5.4 7-10V6z"/><path d="m9 12 2 2 4-4"/>', // TEL-468: privacy
  install: '<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M5 21h14"/>', // TEL-409: install the app
  'add-square': '<rect x="3.5" y="3.5" width="17" height="17" rx="4.5"/><path d="M12 8v8M8 12h8"/>', // iOS «Add to Home Screen»
  'dots-v': '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>', // Android ⋮ menu
  briefcase: '<rect x="2" y="7" width="20" height="14" rx="2"/><path d="M16 7V5a2 2 0 0 0-2-2h-4a2 2 0 0 0-2 2v2"/><path d="M2 13h20"/>',
  alert: '<path d="m10.3 3.9-8.2 14.2A2 2 0 0 0 3.8 21h16.4a2 2 0 0 0 1.7-2.9L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/>',
  refresh: '<path d="M21 12a9 9 0 0 0-15.5-6.2L3 8"/><path d="M3 3v5h5"/><path d="M3 12a9 9 0 0 0 15.5 6.2L21 16"/><path d="M16 16h5v5"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="m19 6-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  heart: '<path d="M19 14c1.49-1.46 3-3.21 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.76 0-3 .5-4.5 2-1.5-1.5-2.74-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4.05 3 5.5l7 7z" fill="currentColor"/>',
  bug: '<path d="m8 2 1.88 1.88"/><path d="M14.12 3.88 16 2"/><path d="M9 7.13v-1a3.003 3.003 0 1 1 6 0v1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6"/><path d="M12 20v-9"/><path d="M6.53 9C4.6 8.8 3 7.1 3 5"/><path d="M6 13H2"/><path d="M3 21c0-2.1 1.7-3.9 3.8-4"/><path d="M20.97 5c0 2.1-1.6 3.8-3.5 4"/><path d="M22 13h-4"/><path d="M17.2 17c2.1.1 3.8 1.9 3.8 4"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
};
const SVG_NS = 'http://www.w3.org/2000/svg';
export const addIcons = (more) => { Object.assign(ICONS, more); }; // icons only some screens need (place-icons.js)
export function icon(name) {
  const s = document.createElementNS(SVG_NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('focusable', 'false');
  s.classList.add('icon', `icon-${name}`);
  s.innerHTML = ICONS[name] || '';
  return s;
}

// ---- fitCardName: a card's name in its header, as in Apple Maps (TEL-337, UI-PROTOCOL U4) ----
// One line at low and mid: 17 px, shrunk down to 14 px before it is cut with "…" (--name-px, --name-n). At up its own
// row, 24 px, less if its longest word would not fit on a line at that size (--name-up-n). The CSS of each card reads
// these. Measured only at low and mid (`head` has no .is-up), with transitions off (U16); call it again when a font
// arrives (U17). `text` is the name itself, for its longest word.
const NAME_PX = 17, NAME_MIN = 14, NAME_UP = 24;
let measureCtx = null;
export function fitCardName(title, head, text = title.textContent) {
  if (head.classList.contains('is-up')) return; // measured again once it is one line
  // no transition while it is measured: with reduced motion app.css gives every change a 0.01 ms one, and the
  // computed size would still be the old one when it is read
  title.style.transition = 'none';
  for (const k of ['--name-px', '--name-n', '--name-up-n']) title.style.removeProperty(k);
  const room = title.clientWidth - 2; // 2 px to spare: a fraction of a pixel over would still draw the "…"
  if (room > 0) {
    const r = document.createRange();
    r.selectNodeContents(title);
    const scale = title.getBoundingClientRect().width / title.offsetWidth || 1; // the growth towards up, if any (U18)
    const w = r.getBoundingClientRect().width / scale;
    let n = NAME_PX;
    if (w > room) {
      n = Math.max(NAME_MIN, Math.floor(NAME_PX * room / w));
      title.style.setProperty('--name-px', `${n}px`);
      title.style.setProperty('--name-n', String(n));
    }
    // up: the whole width of the card
    measureCtx ||= document.createElement('canvas').getContext('2d');
    const cs = getComputedStyle(title);
    measureCtx.font = `${cs.fontWeight} ${NAME_PX}px ${cs.fontFamily}`;
    const longest = Math.max(...String(text).split(/\s+/).map((wd) => measureCtx.measureText(wd).width));
    const upN = Math.max(n, Math.min(NAME_UP, Math.floor(NAME_PX * (head.clientWidth - 2) / (longest * 1.04 || 1)))); // 4%: letter spacing, rounding
    if (upN !== NAME_UP) title.style.setProperty('--name-up-n', String(upN));
  }
  title.style.transition = '';
}

// ---- cardHead: the header of a card with a short, fixed title (TEL-350, UI-PROTOCOL U2–U5) ----
// The kit's .card-head and .card-head-up (css/ui-kit.css): an empty slot · the title, 17 px, centred · ✕. Halfway from
// mid to up the title moves to its own row, 24 px, in a short blur (U4, U10); towards up it grows as a transform (U8).
// With onBack the empty slot is a back button. Nothing runs per frame. Returns { el, destroy }: the view calls destroy()
// when it closes.
export function cardHead({ title, closeLabel, onClose, backLabel, onBack }) {
  const titleEl = h('h1', { class: 'card-title' }, title);
  const closeBtn = h('button', { type: 'button', class: 'btn round g-circle', 'aria-label': closeLabel, title: closeLabel, onclick: onClose }, icon('close'));
  const left = onBack ? h('button', { type: 'button', class: 'btn round g-circle', 'aria-label': backLabel, title: backLabel, onclick: onBack }, icon('back')) : h('span', { 'aria-hidden': 'true' });
  // low ends under this row (js/sheet.js)
  const el = h('header', { class: 'card-head card-head-up', 'data-peek-end': '' }, left, titleEl, closeBtn);
  const sheetEl = document.getElementById('sheet');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const setUp = (on) => {
    if (el.classList.contains('is-up') === on) return;
    el.classList.toggle('is-up', on);
    if (!reduceMotion.matches) titleEl.animate([{ filter: 'blur(3px)' }, { filter: 'blur(0)' }], { duration: 180, easing: 'ease-out' });
  };
  // up while the sheet is full or dragged past halfway from mid to up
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
  return {
    el,
    destroy() {
      mo.disconnect();
      sheetEl?.removeEventListener('sheet:upper', onUpper);
      sheetEl?.removeEventListener('sheet:leave-full', onLeaveUp);
    },
  };
}

// ---- toast: one at a time, bottom-centre above the sheet, announced politely ----
let toastTimer = 0;
let toastHost = null;
export function toast(text, opts = {}) {
  toastHost ||= document.getElementById('toasts') || document.body.appendChild(h('div', { id: 'toasts', class: 'toast-host', 'aria-live': 'polite', 'aria-atomic': 'true', role: 'status' }));
  clearTimeout(toastTimer);
  const { action } = opts;
  // Every toast is a glass card in the middle of the map left above the sheet (TEL-286, TEL-410: Kostas, all messages).
  toastHost.classList.add('toast-host-center');
  const el = h('div', { class: 'toast toast-glass material-lg' }, h('span', { class: 'toast-text' }, text));
  const dismiss = () => {
    clearTimeout(toastTimer);
    if (el.parentNode !== toastHost) return;
    el.classList.remove('show');
    setTimeout(() => el.remove(), 200);
  };
  if (action) {
    // the one button (TEL-51), filled, as on the update message (TEL-286, TEL-410)
    const cls = 'btn primary sm toast-btn press';
    el.append(h('button', { type: 'button', class: cls, onclick: () => { dismiss(); action.onClick?.(); } }, action.label));
  }
  toastHost.replaceChildren(el);
  requestAnimationFrame(() => el.classList.add('show'));
  toastTimer = setTimeout(dismiss, opts.ms ?? (action ? 7000 : 4000));
  return dismiss;
}

export function lineBadge(line) {
  const el = h('span', { class: 'badge' }, String(line?.code ?? ''));
  el.style.background = line?.color || '#757575';
  el.style.color = line?.textColor || '#fff';
  return el;
}

const clock = new Intl.DateTimeFormat('el-GR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Europe/Athens' });
export const fmtClock = (ms) => clock.format(new Date(ms));
