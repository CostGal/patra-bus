// «Ανώνυμα στατιστικά;» (TEL-501, owner: extras): one small glass card on home that asks before anything is counted
// (CLAUDE.md rule 4). Same card and place as the install hint (install-view.js, .ih): just above the sheet, moves with
// it, and the page behind stays usable. Asked once, from the second time the app opens; two equal buttons, and leaving
// home without an answer is a «no». `?stats-ask` shows it any time (for a check on a phone). Styles: css/extras.css (sa-).
import { h, icon } from './ui.js';
import { t } from './i18n.js';
import { getSettings, setSetting } from './store.js';

// Pure: `answered` = settings.usageStats is stored (true or false). With Global Privacy Control nothing would be sent
// whatever the answer, so there is nothing to ask.
export const shouldAsk = ({ answered, first, gpc, preview }) => !!preview || (!answered && !first && gpc !== true);

const SEEN_MS = 2000; // left sooner than this = not really seen: asked again next time
const LEAVE_MS = 260; // the slide back behind the sheet (css .sa-out)

// -> { el, arm({ first }), update(onHome), used }. app.js places el and moves it with the sheet. onYes(): count this open.
export function createStatsAsk({ onYes = () => {}, now = () => Date.now() } = {}) {
  const el = h('div', { class: 'ih sa', role: 'region', hidden: true });
  let armed = false; // asking in this session
  let used = false; // the place above the sheet was taken in this session: the install hint waits for the next one
  let shownAt = 0;

  const hide = () => {
    armed = false;
    if (el.hidden) return;
    el.classList.add('sa-out');
    el.inert = true;
    setTimeout(() => { el.hidden = true; }, LEAVE_MS);
  };
  const answer = (yes) => { setSetting('usageStats', yes); hide(); if (yes) onYes(); };

  function paint() {
    const btn = (label, yes) => h('button', { type: 'button', class: 'g-pill sa-btn press', onclick: () => answer(yes) }, h('span', {}, label));
    el.setAttribute('aria-label', t('Ανώνυμα στατιστικά'));
    el.replaceChildren(
      h('div', { class: 'sa-head' }, icon('chart'), h('strong', {}, t('Ανώνυμα στατιστικά;'))),
      h('p', { class: 'sa-text' }, t('Μετράμε πόσοι ανοίγουν ή εγκαθιστούν την εφαρμογή, ανά πόλη.')),
      h('p', { class: 'sa-text' }, t('Χωρίς όνομα ή τοποθεσία. Αλλάζει στις Ρυθμίσεις.')),
      h('div', { class: 'sa-btns' }, btn(t('Όχι'), false), btn(t('Ναι'), true)));
  }

  function arm({ first = false } = {}) {
    const preview = /[?&]stats-ask\b/.test(globalThis.location?.search || '');
    armed = shouldAsk({ answered: getSettings().usageStats !== undefined, first, gpc: globalThis.navigator?.globalPrivacyControl, preview });
    used = armed;
  }
  function update(onHome) {
    if (!armed) return;
    if (onHome) {
      paint(); // again on a language change
      if (el.hidden) { el.hidden = false; shownAt = now(); }
      return;
    }
    if (el.hidden) return;
    const seen = el.getClientRects().length > 0 && now() - shownAt >= SEEN_MS;
    hide();
    if (seen && getSettings().usageStats === undefined) setSetting('usageStats', false); // no answer = no
  }
  return { el, arm, update, get used() { return used; } };
}
