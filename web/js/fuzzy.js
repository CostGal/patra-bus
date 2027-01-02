// Matching of what someone types against Greek names (TEL-497): same-sounding letters are equal, a word may be cut
// short (still typing), and a long enough word may have a wrong, missing, extra or swapped letter.
import { searchKey, stopKey } from './text.js';

// Same-sounding letters become one ("πανεπιστημιου" → "πανεπιστιμιu").
export const fold = (s) => s
  .replace(/ου/g, 'u').replace(/ει|οι|η|υ/g, 'ι').replace(/αι/g, 'ε').replace(/ω/g, 'ο')
  .replace(/(\p{L})\1/gu, '$1');

// The words of a name that tell it apart: no accents, no «Οδός», «Αγ.» = «Αγίου/Αγίας».
export const plainWords = (name) => searchKey(name)
  .replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim()
  .split(' ')
  .filter((w) => w && !/^(οδοσ|λε[ωο]φοροσ|λε[ωο]φ)$/.test(w)) // λεο-: typed in Latin letters, "Leof."
  .filter((w, _, all) => w !== 'εο' || all.length === 1) // «ΕΟ Λευκίμμης», as Google Maps writes it: Εθνική Οδός
  .map((w) => (/^αγι(ου|ασ|ων|οσ|α|οι)$/.test(w) ? 'αγ' : w));

export const foldWords = (name) => plainWords(name).map(fold);

const typosAllowed = (w) => (/\d/.test(w) || w.length < 5 ? 0 : w.length < 9 ? 1 : 2);

// Fewest letter mistakes that turn `q` into the start of `word`; more than `max` → Infinity.
export function prefixTypos(q, word, max) {
  let before = null;
  let row = Array.from({ length: word.length + 1 }, (_, j) => j);
  for (let i = 1; i <= q.length; i++) {
    const next = [i];
    for (let j = 1; j <= word.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (q[i - 1] === word[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && q[i - 1] === word[j - 2] && q[i - 2] === word[j - 1]) next[j] = Math.min(next[j], before[j - 2] + 1); // swapped
    }
    if (Math.min(...next) > max) return Infinity;
    before = row;
    row = next;
  }
  const best = Math.min(...row);
  return best <= max ? best : Infinity;
}

// How well the typed words match a name's words (both from foldWords), lower is better, Infinity = no match:
// 0 the name starts with them, 1 each starts some word of the name, 1 + n with n letter mistakes in all.
export function matchScore(typed, words) {
  if (!typed.length) return Infinity;
  if (words.join(' ').startsWith(typed.join(' '))) return 0;
  let typos = 0;
  for (const w of typed) {
    let best = Infinity;
    for (const x of words) {
      if (x.startsWith(w)) { best = 0; break; }
      const max = typosAllowed(w);
      if (max) best = Math.min(best, prefixTypos(w, x, max));
    }
    if (best === Infinity) return Infinity;
    typos += best;
  }
  return 1 + typos;
}

// Stops (data.js). Abbreviations whose full word is certain; any other one is matched by stopScore below.
const FULL = { ιν: 'ιεροσ ναοσ', νοσ: 'νοσοκομειο', πλ: 'πλατεια', πανεπ: 'πανεπιστημιου' };

// The folded words of a stop's name. `short`: its abbreviations («Μεγ.», «Μ.»), which stand for any word they begin.
export function stopWords(name) {
  const short = new Set([...searchKey(name).matchAll(/(?<![\p{L}\p{N}.])(\p{L}+)\.(?!\p{L}\.)/gu)].map((m) => m[1]).filter((w) => !FULL[w] && w !== 'αγ'));
  const all = plainWords(stopKey(name));
  return {
    words: all.filter((w) => !short.has(w)).flatMap((w) => (FULL[w] ?? w).split(' ')).map(fold),
    short: all.filter((w) => short.has(w)).map(fold),
  };
}

// A word without its ending, so «Πανεπιστήμιο» = «Πανεπιστημίου» and «Πάτρας» = «Πατρών». Short words stay as they are.
const stem = (w) => {
  const s = w.replace(/[αειοu][σν]?$/, '');
  return s.length >= 4 ? s : w;
};

// How well typed words (folded) match a stop, lower is better, Infinity = no match: 0 each starts a word of the name,
// 1 some only with another ending or against an
// abbreviation, which needs another word of the name typed too. Words of 1–2 letters must be whole («Αγ.» is not «Αγυιά»).
export function stopScore(typed, { words, short }) {
  let score = 0, anchored = false;
  if (!typed.length) return Infinity;
  for (const w of typed) {
    if (words.some((x) => x === w || (w.length > 2 && x.startsWith(w)))) { anchored = true; continue; }
    score = 1;
    if (words.some((x) => stem(x) === stem(w))) { anchored = true; continue; }
    if (!short.some((x) => w.startsWith(x))) return Infinity;
  }
  return anchored ? score : Infinity;
}

// What was typed, as folded words: Latin letters become Greek, usual shorthand is written out («παν/μιο», «πλ. Γεωργίου») and
// little words that people add or leave out do not count («Πανεπιστήμιο της Πάτρας»).
const LITTLE = /^(ο|η|το|οι|τα|του|τησ|των|τον|την|στο|στη|στον|στην|στα|στισ|στουσ)$/;
export function typedWords(text) {
  const k = stopKey(searchKey(text).replace(/παν\/μι/g, 'πανεπιστημι').replace(/κων\/ν/g, 'κωνσταντιν').replace(/νοσ\/μει/g, 'νοσοκομει'));
  const words = plainWords(latinToGreek(k) ?? k);
  const real = words.filter((w) => !LITTLE.test(w));
  return (real.length ? real : words).flatMap((w) => (FULL[w] ?? w).split(' ')).map(fold);
}

// Latin → Greek letters for searching only ("Korinthou" → "κορινθου"). Photon and our own matching ignore accents,
// so none are added. The result is never shown and never becomes a place's name or subtitle: those
// come from Photon's answer or our files. Accents on screen come only from web/js/accents.js (CLAUDE.md, "Names").
// null when the text has a Greek letter or no Latin letter.
const LATIN_PAIRS = { th: 'θ', ch: 'χ', ps: 'ψ', ks: 'ξ', ou: 'ου', mp: 'μπ', nt: 'ντ', gk: 'γκ', ts: 'τσ', tz: 'τζ' };
const STRONG = new Set(['th', 'ch', 'ps', 'ks']);
const LATIN_ONE = {
  a: 'α', b: 'β', c: 'κ', d: 'δ', e: 'ε', f: 'φ', g: 'γ', h: 'η', i: 'ι', j: 'τζ', k: 'κ', l: 'λ', m: 'μ',
  n: 'ν', o: 'ο', p: 'π', q: 'κ', r: 'ρ', s: 'σ', t: 'τ', u: 'υ', v: 'β', w: 'ω', x: 'ξ', y: 'υ', z: 'ζ',
};
export function latinToGreek(s) {
  s = String(s || '');
  if (/[Ͱ-Ͽἀ-῿]/.test(s) || !/[a-z]/i.test(s)) return null;
  const low = s.toLowerCase();
  let out = '';
  for (let i = 0; i < low.length; ) {
    const pair = low.slice(i, i + 2);
    // th/ch/ps/ks win over an overlapping pair: "Korinthou" is κορι-ν-θου, not κορι-ντ-ηου.
    const yields = !STRONG.has(pair) && STRONG.has(low.slice(i + 1, i + 3));
    const two = !yields && LATIN_PAIRS[pair];
    if (two) { out += two; i += 2; continue; }
    out += LATIN_ONE[low[i]] ?? low[i];
    i += 1;
  }
  return out.replace(/σ(?![\p{L}])/gu, 'ς');
}
