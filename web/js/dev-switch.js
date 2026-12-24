// The branch menu of the DEV panel. Only on the dev site (dev-site/switcher.js serves /__b/), never in the real app.
// Two ways in: js/dev-tools.js opens branchMenu() from its panel, and the dev site adds this file to every page of a
// branch it shows. There it puts the dev site's own DEV button and panel (js/dev-tools.js), so every branch, also one
// from `main` that has none, gets the same tools: demo data, versions, a way back.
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

// Pure, for tests: «TEL-66, TEL-185: arrival tiles» -> { tel: 'TEL-66, TEL-185', title: 'arrival tiles' }.
export function splitTitle(s) {
  const m = /^(TEL-\d+[^:]*):\s*(.+)$/.exec(s || '');
  return m ? { tel: m[1].trim(), title: m[2] } : { tel: '', title: s || '' };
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

// What the DEV panel says about the branch on screen: { pr, title }.
export function currentBranch() {
  const here = slugAt(location.pathname);
  const p = here && (savedList() || []).find((x) => x.slug === here);
  if (p) return { pr: p.pr, title: splitTitle(p.title).title };
  return { pr: null, title: here || 'dev' };
}

export function branchMenu() {
  const here = slugAt(location.pathname);
  const btn = (b) => h('button', {
    type: 'button', class: 'devb-row' + (b.slug === here ? ' on' : ''), 'aria-current': b.slug === here ? 'true' : null,
    onclick: () => go(b),
  }, h('span', { class: 'devb-title' }, b.pr ? h('b', {}, b.pr) : null, b.title), h('small', {}, b.note));
  const dev = { slug: '', title: 'dev', note: t('Το κανονικό dev') };
  const rows = h('div', { class: 'devb-list' });
  const line = (text) => h('div', { class: 'devp-k' }, text);
  const show = (list, ...more) => {
    const items = (list || []).map((p) => {
      const { tel, title } = splitTitle(p.title);
      return { slug: p.slug, pr: p.pr, title, note: [tel, p.base].filter(Boolean).join(' · ') };
    });
    if (list && here && !items.some((p) => p.slug === here)) items.unshift({ slug: here, title: here, note: t('Κλειστό PR') });
    rows.replaceChildren(btn(dev), ...more, ...items.map(btn));
  };
  const saved = savedList();
  show(saved, line(t('Φόρτωση…')));
  loadList().then((list) => (list ? show(list) : show(saved, line(t('Η λίστα δεν φορτώθηκε')))));
  return rows;
}

// ---- on a branch's page, added by the dev site
async function mountOnBranch() {
  const tag = document.getElementById('demo-tag');
  if (!tag) return;
  const base = new URL('js/', location.origin + location.pathname.match(/^\/__b\/[^/]+\//)[0]).href;
  const { mountDevBadge } = await import('./dev-tools.js');
  // The branch's own modules, the very ones its app is running, so the panel shows its version and its last answer.
  const [i18n, api, update] = await Promise.all(['i18n', 'api', 'app-update'].map((f) => import(`${base}${f}.js`).catch(() => ({}))));
  mountDevBadge(tag, { ...i18n, ...api, ...update });
}

// Loaded from the site's root while the page is a branch's = added by the dev site. A branch's own copy has its own path.
if (typeof document !== 'undefined' && slugAt(location.pathname) && !slugAt(new URL(import.meta.url).pathname)) mountOnBranch();
