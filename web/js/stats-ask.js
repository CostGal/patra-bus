// «Ανώνυμα στατιστικά;» (TEL-501, owner: extras): one glass card on home that asks before anything is counted (CLAUDE.md
// rule 4). High and centred over the map, which dims a little behind it; the sheet stays bright and everything stays
// usable, and touching the map lifts the dim. It blurs in; an answer morphs it into a short thank-you, the same for both
// answers, that leaves by itself. Asked once, from the second time the app opens; leaving home without an answer is a
// «no». `?stats-ask` shows it any time (for a check on a phone). Styles: css/extras.css (sa-).
import { h, icon } from './ui.js';
import { t } from './i18n.js';
import { getSettings, setSetting } from './store.js';

// Pure: `answered` = settings.usageStats is stored (true or false). With Global Privacy Control nothing would be sent
// whatever the answer, so there is nothing to ask.
export const shouldAsk = ({ answered, first, gpc, preview }) => !!preview || (!answered && !first && gpc !== true);

const SEEN_MS = 2000; // left sooner than this = not really seen: asked again next time
const ENTER_MS = 500; // home settles first
const LEAVE_MS = 450; // the blur out (css .sa.sa-out)
const THANKS_MS = 2200; // the thank-you, morph included

// -> { el, arm({ first }), update(onHome), move(visible), used }. app.js places el; move() keeps the dim above the sheet.
// onYes(): count this open.
export function createStatsAsk({ onYes = () => {}, now = () => Date.now() } = {}) {
  const dim = h('div', { class: 'sa-dim' });
  const ask = h('div', { class: 'sa-ask' });
  const thanks = h('div', { class: 'sa-thanks', role: 'status' });
  const card = h('div', { class: 'sa-card', role: 'region' }, ask, thanks);
  const el = h('div', { class: 'sa sa-out', hidden: true }, dim, card);
  let armed = false; // asking in this session
  let used = false; // the question was shown in this session: the install hint waits for the next one
  let shownAt = 0;
  let timer = 0;

  const later = (fn, ms) => { clearTimeout(timer); timer = setTimeout(fn, ms); };
  const onTouch = (e) => { if (e.target.closest?.('#map')) el.classList.add('sa-lit'); };

  function show() {
    el.hidden = false;
    shownAt = now();
    document.addEventListener('pointerdown', onTouch, true);
    later(() => el.classList.remove('sa-out'), ENTER_MS);
  }
  function hide() {
    armed = false;
    if (el.hidden) return;
    document.removeEventListener('pointerdown', onTouch, true);
    el.classList.add('sa-out');
    el.inert = true;
    later(() => { el.hidden = true; }, LEAVE_MS);
  }
  function answer(yes) {
    if (!armed) return;
    armed = false;
    setSetting('usageStats', yes);
    if (yes) onYes();
    // the card's own size, from the question's to the thank-you's: css .sa-card moves between the two
    const { offsetWidth: w, offsetHeight: ht } = card;
    thanks.replaceChildren(icon('check'), h('strong', {}, t('Ευχαριστούμε!')));
    Object.assign(card.style, { width: `${w}px`, height: `${ht}px` });
    const [tw, th] = [thanks.offsetWidth, thanks.offsetHeight];
    void card.offsetWidth;
    ask.inert = true;
    el.classList.add('sa-done');
    Object.assign(card.style, { width: `${tw}px`, height: `${th}px`, marginTop: `${(ht - th) / 2}px` });
    later(hide, THANKS_MS);
  }

  function paint() {
    const btn = (label, yes) => h('button', { type: 'button', class: 'g-pill sa-btn press', onclick: () => answer(yes) }, h('span', {}, label));
    card.setAttribute('aria-label', t('Ανώνυμα στατιστικά'));
    ask.replaceChildren(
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
    if (!onHome) {
      const seen = armed && !el.hidden && el.getClientRects().length > 0 && now() - shownAt >= SEEN_MS;
      if (!el.hidden) hide();
      if (seen && getSettings().usageStats === undefined) setSetting('usageStats', false); // no answer = no
      return;
    }
    if (!armed) return;
    paint(); // again on a language change
    if (el.hidden) show();
  }
  const move = (visible) => { dim.style.transform = visible ? `translateY(${-visible}px)` : ''; };
  return { el, arm, update, move, get used() { return used; } };
}
