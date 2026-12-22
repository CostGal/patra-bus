// The branch picker of the DEV panel. Only on the dev site (dev-site/switcher.js serves /__b/), never in the real app.
// Two ways in: js/dev-tools.js puts branchSection() in its panel, and the dev site adds this file to every page of a
// branch it shows, so a branch without the DEV panel (from `main`) still has the button and a way back.
import { h } from './ui.js';
import { t } from './i18n.js';

const LABEL = 'patra-bus:dev-pr'; // sessionStorage: the number shown on the button, only while the app is open

// Pure, for tests.
export const isDevSite = (loc) => /(^|-)patra-bus-dev\.patra-bus\.workers\.dev$/.test(loc?.hostname || '');
export const slugAt = (path) => /^\/__b\/([^/]+)\//.exec(path || '')?.[1] || '';
// Same screen (hash) and same test state (search) on the other branch.
export const branchUrl = (slug, loc) => (slug ? `/__b/${slug}/` : '/') + (loc.search || '') + (loc.hash || '');

// GitHub often answers «too many requests» to the dev site, whose address on the internet is shared with others; the next
// try usually works. The last good list stays on the device, so the panel has something to show at once.
const SAVED = 'patra-bus:dev-prs';
const savedList = () => { try { return JSON.parse(localStorage.getItem(SAVED)); } catch { return null; } };
export async function loadList({ fetchFn = fetch, tries = 8, waitMs = 700 } = {}) {
  for (let i = 0; i < tries; i++) {
    if (i) await new Promise((r) => setTimeout(r, waitMs));
    try {
      const res = await fetchFn('/__b/api/list');
      if (!res.ok) continue;
      const list = await res.json();
      try { localStorage.setItem(SAVED, JSON.stringify(list)); } catch { /* ignore */ }
      return list;
    } catch { /* try again */ }
  }
  return null;
}

function go(b) {
  try { sessionStorage.setItem(LABEL, `${b.slug}:${b.pr || ''}`); } catch { /* ignore */ }
  location.assign(branchUrl(b.slug, location));
}

export function badgeText() {
  const here = slugAt(location.pathname);
  if (!here) return 'DEV';
  let saved = [];
  try { saved = (sessionStorage.getItem(LABEL) || '').split(':'); } catch { /* ignore */ }
  return saved[0] === here && saved[1] ? `DEV ${saved[1]}` : 'DEV PR';
}

export function branchSection() {
  const here = slugAt(location.pathname);
  const btn = (b) => h('button', {
    type: 'button', class: 'devp-branch' + (b.slug === here ? ' on' : ''), 'aria-current': b.slug === here ? 'true' : null,
    onclick: () => go(b),
  }, h('span', {}, b.title), h('small', {}, b.note));
  const dev = { slug: '', title: 'dev', note: t('Το κανονικό dev') };
  const rows = h('div', { class: 'devp-list' });
  const line = (text) => h('div', { class: 'devp-k' }, text);
  const show = (list, ...more) => {
    const items = (list || []).map((p) => ({ ...p, note: `PR ${p.pr} · ${p.base}` }));
    if (list && here && !items.some((p) => p.slug === here)) items.unshift({ slug: here, title: here, note: t('Κλειστό PR') });
    rows.replaceChildren(btn(dev), ...more, ...items.map(btn));
  };
  const saved = savedList();
  show(saved, line(t('Φόρτωση…')));
  loadList().then((list) => (list ? show(list) : show(saved, line(t('Η λίστα δεν φορτώθηκε')))));
  return h('div', { class: 'devp-branches' }, h('div', { class: 'devp-sub' }, t('Ποιο branch βλέπεις')), rows);
}

// ---- on a branch's page, added by the dev site
function openOwn() {
  const old = document.querySelector('.devp');
  if (old) return old.remove();
  const panel = h('div', { class: 'devp', role: 'dialog', 'aria-label': t('Εργαλεία dev') },
    h('div', { class: 'devp-head' }, h('span', { class: 'devp-title' }, 'DEV'),
      h('button', { type: 'button', class: 'devp-btn', onclick: () => panel.remove() }, t('Κλείσιμο'))),
    branchSection());
  document.body.append(panel);
}

function mountOnBranch() {
  const tag = document.getElementById('demo-tag');
  if (!tag) return;
  document.head.append(h('link', { rel: 'stylesheet', href: new URL('../css/dev.css', import.meta.url).href }));
  tag.textContent = badgeText();
  tag.classList.add('dev-tag');
  tag.hidden = false;
  tag.setAttribute('role', 'button');
  tag.tabIndex = 0;
  const press = (e) => {
    // js/dev-tools.js of the branch is running when its stylesheet is there: its panel opens, and gets the list if it is
    // an older one without it.
    if (document.getElementById('dev-css')) {
      setTimeout(() => {
        const panel = document.querySelector('.devp');
        if (panel && !panel.querySelector('.devp-branches')) panel.querySelector('.devp-head').after(branchSection());
      });
      return;
    }
    e.preventDefault(); e.stopImmediatePropagation();
    openOwn();
  };
  tag.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); });
  tag.addEventListener('click', press);
  tag.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') press(e); });
}

// Loaded from the site's root while the page is a branch's = added by the dev site. A branch's own copy has its own path.
if (typeof document !== 'undefined' && slugAt(location.pathname) && !slugAt(new URL(import.meta.url).pathname)) mountOnBranch();
