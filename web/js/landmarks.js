// The city's known places (TEL-524): universities, hospitals, the port, squares, churches, neighbourhoods. On the device, so
// they are found while typing, offline, with a wrong letter and by the name people use («Πανεπιστήμιο Πατρών», which
// OpenStreetMap calls «Πανεπιστημιούπολη Πατρών»). landmarks.json: [name, OSM tag, lat, lng, English name, other names], built
// by scripts/build-landmarks.mjs.
import { haversine } from './geo.js';
import { city, dataDir } from './cities.js';
import { foldWords, latinToGreek, matchScore, stopScore, stopWords, typedWords } from './fuzzy.js';
import { stopKey } from './text.js';

const greek = (s) => latinToGreek(s) ?? s;
export const toLandmark = ([name, tag, lat, lng, en = '', others = []], i) => ({
  name, tag, lat, lng, en, order: others.length ? i : Infinity, // best known first (landmark-names.json)
  names: [name, en, ...others].filter(Boolean).map((n) => ({ key: foldWords(greek(stopKey(n))).join(' '), ...stopWords(greek(n)) })),
});

const files = new Map(); // city id → promise of [landmark]
export function loadLandmarks(c = city()) {
  if (!files.has(c.id)) {
    files.set(c.id, fetch(dataDir(c) + 'landmarks.json')
      .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
      .then((j) => (j.places || []).map(toLandmark))
      .catch(() => { files.delete(c.id); return []; })); // none now, retried at the next search
  }
  return files.get(c.id);
}

// → [{ name, en, tag, lat, lng, exact?, sure? }], best first. Score: -1 a name is what was typed, 0 a name starts as typed (`exact`), 1 every word starts one
// of its words (`sure`), 2 with another ending or an abbreviation, 3+ with a wrong letter, only when nothing else matches.
export function matchLandmarks(list, text, near, limit = 3) {
  const typed = typedWords(text);
  const start = typed.join(' ');
  if (start.length < 3) return [];
  const scored = (score) => list.map((p) => ({ p, score: Math.min(...p.names.map(score)), dist: haversine(near, p) })).filter((h) => h.score < Infinity);
  let hits = scored((n) => (n.key === start ? -1 : n.key.startsWith(start) ? 0 : 1 + stopScore(typed, n)));
  if (!hits.length && !/\d/.test(text)) hits = scored((n) => 2 + matchScore(typed, n.words));
  return hits.sort((a, b) => a.score - b.score || (a.p.order === b.p.order ? 0 : a.p.order - b.p.order) || a.dist - b.dist).slice(0, limit)
    .map(({ p: { names, order, ...p }, score }) => ({ ...p, ...(score <= 0 && start.length >= 4 ? { exact: true } : {}), ...(score < 2 ? { sure: true } : {}) }));
}
