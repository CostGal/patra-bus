// Destination search (owner: geocode): local stops first, then Photon (OSM geocoder, no key).
// Place = { kind: 'stop'|'place', name, subtitle, lat, lng, stopCode?, approx? }
import { loadData, rankStops, LOOSE_TIER } from './data.js';
import { t, N_, lang } from './i18n.js';
import { searchKey, stopKey } from './text.js';
import { haversine, inArea, nearestStops } from './geo.js';
import { city } from './cities.js';
import { findAddress } from './addresses.js';
import { foldWords, latinToGreek, matchScore } from './fuzzy.js';
import { loadStreets, matchStreets } from './streets.js';
import { loadPlaces, matchPlaces } from './extra-places.js';
import { loadLandmarks, matchLandmarks } from './landmarks.js';

export { latinToGreek };

const PHOTON = 'https://photon.komoot.io/api/';
// TEL-309: without `lang`, Photon picks the names from the browser's Accept-Language, and a Greek phone that also lists
// English gets "St. Andrew" for «Άγιος Ανδρέας». `default` = the local (Greek) OSM name; the English app asks for `en`.
// TEL-303: a query typed in Greek letters asks for the Greek names in the English app too, so «Άγιος Ανδρέας» still
// matches its church by name (rankExact) instead of coming back as "St. Andrew".
const GREEK = /[\u0370-\u03ff\u1f00-\u1fff]/;
const photonLang = (text) => (lang() === 'en' && !GREEK.test(text) ? 'en' : 'default');
const photonBbox = ({ west, south, east, north }) => `${west},${south},${east},${north}`; // minLon,minLat,maxLon,maxLat
const TTL_MS = 10 * 60 * 1000;
const MAX_CACHE = 40;
const TIMEOUT_MS = 6000;

const cache = new Map(); // key → { at, places }
const getData = () => loadData(); // cached per city in data.js
const isAbort = (e) => e?.name === 'AbortError';
const abortError = () => Object.assign(new Error('aborted'), { name: 'AbortError' });

// "Δημοτική Ενότητα Πατρέων" → "Πατρέων"; "4η Κοινότητα Πατρών - Κεντρικός Τομέας" → "Πατρών - Κεντρικός Τομέας"
const cleanArea = (s) => String(s || '').replace(/^Δημοτική Ενότητα\s+/u, '').replace(/^\d+\S*\s+Κοινότητα\s+/u, '').trim();

// Stops grouped by name (both sides of a road are one place), nearest side wins. Synchronous, so the UI can
// show them instantly while Photon is still loading.
export function stopPlaces(data, q, { near, limit = 4 } = {}) {
  const k = stopKey(q);
  const groups = new Map();
  for (const { s, tier } of rankStops(data, q).slice(0, 40)) {
    const g = groups.get(s.key) || groups.set(s.key, { stops: [], lines: new Set(), loose: Math.max(0, tier - LOOSE_TIER + 1) }).get(s.key);
    g.stops.push(s);
    s.lineCodes.forEach((c) => g.lines.add(c));
  }
  const ref = near || city().center;
  const places = [...groups.entries()].map(([key, g]) => {
    const stop = g.stops.reduce((a, b) => (haversine(ref, b) < haversine(ref, a) ? b : a));
    const lines = [...g.lines].sort((a, b) => a.localeCompare(b, 'el', { numeric: true }));
    const shown = lines.slice(0, 5).join(' · ') + (lines.length > 5 ? ' …' : '');
    return {
      place: { kind: 'stop', name: stop.displayName, subtitle: t('Στάση {code}', { code: stop.code }) + (shown ? ` · ${shown}` : ''), lat: stop.lat, lng: stop.lng, stopCode: stop.code, stopKey: key },
      prefix: key.startsWith(k) || stop.code === q.trim() ? 0 : 1, loose: g.loose, dist: haversine(ref, stop),
    };
  });
  places.sort((a, b) => a.prefix - b.prefix || a.loose - b.loose || a.dist - b.dist);
  return places.slice(0, limit).map((x) => x.place);
}

// What a Photon result is, from its OSM tag (`osm_key/osm_value`), so the rider can tell the church from the
// stop next to it (TEL-175). A short curated list: an unknown tag shows no type rather than a guess.
// The full OSM preset list (about 1,100 types) is TEL-307.
const PLACE_TYPES = {
  'amenity/place_of_worship': N_('Ναός'),
  'amenity/hospital': N_('Νοσοκομείο'),
  'amenity/clinic': N_('Κλινική'),
  'amenity/doctors': N_('Ιατρείο'),
  'amenity/pharmacy': N_('Φαρμακείο'),
  'amenity/kindergarten': N_('Νηπιαγωγείο'),
  'amenity/school': N_('Σχολείο'),
  'amenity/college': N_('Σχολή'),
  'amenity/university': N_('Πανεπιστήμιο'),
  'amenity/library': N_('Βιβλιοθήκη'),
  'amenity/cafe': N_('Καφέ'),
  'amenity/restaurant': N_('Εστιατόριο'),
  'amenity/fast_food': N_('Γρήγορο φαγητό'),
  'amenity/bar': N_('Μπαρ'),
  'amenity/bank': N_('Τράπεζα'),
  'amenity/post_office': N_('Ταχυδρομείο'),
  'amenity/police': N_('Αστυνομία'),
  'amenity/townhall': N_('Δημαρχείο'),
  'amenity/theatre': N_('Θέατρο'),
  'amenity/cinema': N_('Κινηματογράφος'),
  'amenity/fuel': N_('Βενζινάδικο'),
  'amenity/parking': N_('Πάρκινγκ'),
  'amenity/marketplace': N_('Αγορά'),
  'amenity/bus_station': N_('Σταθμός λεωφορείων'),
  'amenity/ferry_terminal': N_('Σταθμός πλοίων'),
  'highway/bus_stop': N_('Στάση λεωφορείου'),
  'railway/station': N_('Σιδηροδρομικός σταθμός'),
  'aeroway/aerodrome': N_('Αεροδρόμιο'),
  'shop/supermarket': N_('Σουπερμάρκετ'),
  'shop/bakery': N_('Φούρνος'),
  'shop/mall': N_('Εμπορικό κέντρο'),
  'tourism/hotel': N_('Ξενοδοχείο'),
  'tourism/museum': N_('Μουσείο'),
  'tourism/attraction': N_('Αξιοθέατο'),
  'historic/castle': N_('Κάστρο'),
  'leisure/park': N_('Πάρκο'),
  'leisure/stadium': N_('Στάδιο'),
  'leisure/sports_centre': N_('Αθλητικό κέντρο'),
  'natural/beach': N_('Παραλία'),
  'place/square': N_('Πλατεία'),
  'place/city': N_('Πόλη'),
  'place/town': N_('Πόλη'),
  'place/village': N_('Χωριό'),
  'place/suburb': N_('Περιοχή'),
  'place/quarter': N_('Περιοχή'),
  'place/neighbourhood': N_('Περιοχή'),
};
// Photon `type` for results without a known tag: a street, or a bare address (an unnamed house).
export function placeType(p = {}) {
  const k = PLACE_TYPES[`${p.osm_key}/${p.osm_value}`];
  if (k) return k;
  if (p.type === 'street') return N_('Οδός');
  if (p.type === 'house' && !p.name && p.housenumber) return N_('Διεύθυνση');
  return null;
}

// House number in the user's own query, to tell an exact address match from a street/nearby-POI fallback
// (Greek housenumber coverage in OSM is patchy). A house-number token is 1–4 digits with at most one letter
// after ("10", "335Α", "12b"), or a range of them ("37-41" → 37). "25ης" (ordinal) and "26221" (postcode)
// are not. The last such token wins ("25ης Μαρτίου 10" → "10"); a query that is only a number (a stop code)
// has none.
const HOUSE_TOKEN = /^(\d{1,4})\p{L}?(?:-\d{1,4}\p{L}?)?$/u;
const tokens = (q) => String(q || '').split(/[\s,]+/).filter(Boolean);
function houseToken(q) {
  const toks = tokens(q);
  for (let i = toks.length - 1; i >= 0; i--) {
    const m = HOUSE_TOKEN.exec(toks[i]);
    if (m) return toks.some((t, j) => j !== i && /\p{L}/u.test(t)) ? { i, num: m[1] } : null;
  }
  return null;
}
export const queryNumber = (q) => houseToken(q)?.num ?? null;
// The query without its house-number token ("Κορίνθου 121" → "Κορίνθου").
export function stripNumber(q) {
  const h = houseToken(q);
  const toks = tokens(q);
  return (h ? toks.filter((_, j) => j !== h.i) : toks).join(' ');
}

// Does an OSM housenumber ("37", "37-41", "37Α", "35,37") cover the number the user typed? Compared as
// integers: these are house numbers, not stop/line codes.
export function numberMatches(housenumber, qNum) {
  const n = parseInt(qNum, 10);
  if (housenumber == null || !Number.isFinite(n)) return false;
  return String(housenumber).split(/[,;/]/).some((part) => {
    const s = part.trim();
    const range = /^(\d+)\s*-\s*(\d+)/.exec(s);
    if (range) return +range[1] <= n && n <= +range[2];
    const lead = /^\d+/.exec(s);
    return !!lead && parseInt(lead[0], 10) === n;
  });
}

// Photon GeoJSON feature → Place (null when unusable or outside the active city's area).
// `queryNumber`: when given and the feature's housenumber does not match it, the place is flagged
// `approx: true` — a street-level or nearby-POI result standing in for an exact address (never silent).
// `approx: true` forces the flag (the street fallback of photon()).
// OpenStreetMap bus stops are dropped (TEL-161): our own stops already cover them, with the official names.
export function mapPhoton(f, { queryNumber: qNum = null, approx: forceApprox = false } = {}) {
  const p = f?.properties || {};
  const [lng, lat] = f?.geometry?.coordinates || [];
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !inArea({ lat, lng })) return null;
  if (p.osm_key === 'highway' && p.osm_value === 'bus_stop') return null;
  const street = [p.street, p.housenumber].filter(Boolean).join(' ');
  const name = p.name || street;
  if (!name) return null;
  const area = p.locality || cleanArea(p.city) || cleanArea(p.district);
  const approx = forceApprox || (!!qNum && !numberMatches(p.housenumber, qNum));
  const type = placeType(p);
  const parts = [type ? t(type) : '', approx ? t('κατά προσέγγιση') : '', p.name ? street : '', area].filter((x) => x && x !== name);
  return { kind: 'place', name, subtitle: [...new Set(parts)].join(' · '), lat, lng, ...(approx ? { approx: true } : {}), ...(p.type === 'street' ? { road: true } : {}) };
}

// Drop remote places that duplicate a local one (same name nearby, or practically the same spot).
export function mergePlaces(local, remote) {
  const out = [...local];
  for (const r of remote) {
    const rk = searchKey(r.name);
    const dup = out.some((p) => {
      const d = haversine(p, r);
      return d < 15 || (d < 400 && searchKey(p.name) === rk);
    });
    if (!dup) out.push(r);
  }
  return out;
}

const pt = (f) => ({ lat: f.geometry.coordinates[1], lng: f.geometry.coordinates[0] });
// The street a query with a house number means. Photon returns a street as several parts with the same name, not always
// all of them: the parts named like its best match. [] when there is no street among the features.
function streetParts(ok) {
  const roads = ok.filter((f) => f.properties?.osm_key === 'highway' && f.properties?.name);
  const k = roads.length && searchKey(roads[0].properties.name);
  return roads.filter((f) => searchKey(f.properties.name) === k);
}
// The part nearest the parts' average point (the middle of the street), or null.
function pickStreet(ok) {
  const group = streetParts(ok);
  if (!group.length) return null;
  const mid = group.reduce((a, f) => ({ lat: a.lat + pt(f).lat / group.length, lng: a.lng + pt(f).lng / group.length }), { lat: 0, lng: 0 });
  return group.reduce((a, b) => (haversine(mid, pt(b)) < haversine(mid, pt(a)) ? b : a));
}

// Street fallback: one place for a street whose house number OSM lacks: its middle. No street among the features →
// the first usable one. Always `approx: true`.
export function streetPlace(features) {
  const ok = (features || []).filter((f) => mapPhoton(f));
  return ok.length ? [mapPhoton(pickStreet(ok) || ok[0], { approx: true })] : [];
}

// TEL-497: the number's own spot on that street, estimated from our address file ("Πανεπιστημίου 226" lies between 224
// and 240). Same shape as a Photon address. Its area comes from the part of the street nearest the spot, not from the
// street's middle: a long street crosses several. `locality` is the neighbourhood at that part's own middle, so it is
// used only when that is near. `approx: true` unless the spot is sure and lies where Photon has the street (streets with
// the same name share one entry in the file). [] when the street or the number is not covered.
const SAME_AREA_M = 500;
const STREET_PAD = 0.002; // degrees (~200 m) around the box of all the parts
function onStreet(parts, at) {
  const boxes = parts.map((f) => f.properties.extent || [pt(f).lng, pt(f).lat, pt(f).lng, pt(f).lat]); // west, north, east, south
  const edge = (i, pick) => pick(...boxes.map((b) => b[i]));
  return at.lng >= edge(0, Math.min) - STREET_PAD && at.lng <= edge(2, Math.max) + STREET_PAD
    && at.lat >= edge(3, Math.min) - STREET_PAD && at.lat <= edge(1, Math.max) + STREET_PAD;
}
async function numberPlace(features, qNum) {
  const ok = (features || []).filter((f) => mapPhoton(f));
  const parts = streetParts(ok);
  if (!parts.length) return [];
  const { name } = parts[0].properties;
  const at = await findAddress(latinToGreek(name) ?? name, qNum);
  if (!at) return [];
  const far = (f) => haversine(at, pt(f));
  const here = onStreet(parts, at);
  const part = parts.reduce((a, b) => (far(b) < far(a) ? b : a));
  const { locality, city: town, district } = here ? part.properties : {};
  const place = mapPhoton({
    geometry: { coordinates: [at.lng, at.lat] },
    properties: { street: name, housenumber: qNum, type: 'house', locality: far(part) <= SAME_AREA_M ? locality : null, city: town, district },
  }, { approx: !(at.sure && here) });
  return place ? [place] : [];
}

// Photon did not answer: a typed street + number can still be found in our own file, under the name as typed.
async function typedPlace(q) {
  const qNum = queryNumber(q);
  if (!qNum) return [];
  const street = stripNumber(q);
  const at = await findAddress(latinToGreek(street) ?? street, qNum);
  if (!at || !inArea(at)) return [];
  const subtitle = t('Διεύθυνση') + (at.sure ? '' : ` · ${t('κατά προσέγγιση')}`);
  return [{ kind: 'place', name: `${street} ${qNum}`, subtitle, lat: at.lat, lng: at.lng, ...(at.sure ? {} : { approx: true }) }];
}

// What our own files know about the text, with no request to anyone: streets that match while it is still being typed or
// has a wrong letter, and with a house number its spot on them. `road`: it is a street. `done`: nothing left to ask Photon.
export async function ownPlaces(q, { near } = {}) {
  const qNum = queryNumber(q);
  const text = qNum ? stripNumber(q) : String(q || '').trim();
  if (text.length < 2) return [];
  const streets = await loadStreets();
  const found = matchStreets(streets, latinToGreek(text) ?? text, near || city().center, 3);
  const place = (s, more) => ({ kind: 'place', name: s.name, subtitle: t('Οδός'), lat: s.lat, lng: s.lng, road: true, ...(s.street !== s.name ? { street: s.street } : {}), ...more });
  if (!qNum) return found.map((s) => place(s));
  const names = [...new Map(found.map((s) => [searchKey(s.street), s])).values()];
  const out = [];
  for (const s of names) {
    const at = await findAddress(s.street, qNum);
    if (!at || !inArea(at)) continue;
    const one = streets.filter((x) => searchKey(x.name) === searchKey(s.street)).length === 1; // else: which of them?
    const sure = at.sure && one && !s.loose;
    const subtitle = t('Διεύθυνση') + (sure ? '' : ` · ${t('κατά προσέγγιση')}`);
    out.push({ kind: 'place', name: `${s.name} ${qNum}`, subtitle, lat: at.lat, lng: at.lng, ...(s.street !== s.name ? { street: `${s.street} ${qNum}` } : {}), ...(sure ? { done: true } : { approx: true }) });
  }
  return out.length || !names.length ? out : [place(names[0], { subtitle: `${t('Οδός')} · ${t('κατά προσέγγιση')}`, approx: true })];
}

// Our own places, then Photon's: a street or a number we already have is not listed twice, it only gains Photon's
// subtitle (the area). `street`: the name on the map, when the street was found under another one. Photon returns a long
// street as several parts: all of them are that one street.
export function joinPlaces(own, remote) {
  const out = own.map((p) => ({ ...p }));
  for (const r of remote) {
    const same = out.filter((p) => [p.name, p.street].some((n) => n && searchKey(n) === searchKey(r.name)) && (p.road ? r.road : haversine(p, r) < 400));
    if (!same.length) { out.push(r); continue; }
    const p = same.reduce((a, b) => (haversine(r, b) < haversine(r, a) ? b : a));
    if (!p.area && !!p.approx === !!r.approx && haversine(p, r) < 500) { p.subtitle = r.subtitle; p.area = true; }
  }
  return out.map(({ area, street, ...p }) => p);
}

// The places only our map has (extra-places.js) come after OpenStreetMap's own answers for a name, but before a street that
// only looks like what was typed. The nearest stop in the subtitle tells the branches of a chain apart.
export function addExtra(places, extra, q, stops = []) {
  const typed = foldWords(latinToGreek(q) ?? q);
  const looksLike = (p) => p.road && matchScore(typed, foldWords(p.name)) > 1;
  const fresh = extra.filter((x) => !places.some((p) => searchKey(p.name) === searchKey(x.name) && haversine(p, x) < 400));
  if (!fresh.length) return places;
  const shown = fresh.map(({ type, ...x }) => {
    const stop = nearestStops(stops, x, { limit: 1, maxMeters: 500 })[0]?.stop;
    return { kind: 'place', ...x, subtitle: [type && t(type), stop && t('στάση {name}', { name: stop.displayName })].filter(Boolean).join(' · ') };
  });
  return [...places.filter((p) => !looksLike(p)), ...shown, ...places.filter(looksLike)];
}

// The known places of our own file (landmarks.js) as places. The nearest stop in the subtitle tells two churches with one name apart.
async function ownLandmarks(q, { near, stops = [] } = {}) {
  const english = photonLang(q) === 'en';
  return matchLandmarks(await loadLandmarks(), q, near || city().center).map(({ tag, en, name, ...p }) => {
    const stop = nearestStops(stops, p, { limit: 1, maxMeters: 500 })[0]?.stop;
    const type = PLACE_TYPES[tag];
    return { kind: 'place', name: (english && en) || name, subtitle: [type && t(type), stop && t('στάση {name}', { name: stop.displayName })].filter(Boolean).join(' · '), ...p, names: [name, en].filter(Boolean) };
  });
}

// Landmarks with everything else found: the sure ones first, the ones that only look like it last. The same place from
// Photon goes, whichever language its name is in.
const SAME_LANDMARK_M = 1000; // a campus or a port: two points of one place can be far apart
export function joinLandmarks(landmarks, places) {
  const same = (p) => !p.road && landmarks.some((l) => l.names.some((n) => searchKey(n) === searchKey(p.name)) && haversine(l, p) < SAME_LANDMARK_M);
  const clean = ({ names, sure, ...l }) => l;
  return [...landmarks.filter((l) => l.sure).map(clean), ...places.filter((p) => !same(p)), ...landmarks.filter((l) => !l.sure).map(clean)];
}

// Everything our own files know, with no request to anyone: shown while Photon is still loading.
export async function instantPlaces(q, { near, data } = {}) {
  return joinLandmarks(await ownLandmarks(q, { near, stops: data?.stops }), await ownPlaces(q, { near }));
}

// One Photon request → its raw features (cached per text and coarse position, so "Κορίνθου 5" and
// "Κορίνθου 7" share the street request).
async function fetchFeatures(text, ref, signal) {
  const pl = photonLang(text);
  const key = `${city().id}|${pl}|${searchKey(text)}|${ref.lat.toFixed(2)},${ref.lng.toFixed(2)}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.features;
  const url = new URL(PHOTON);
  url.searchParams.set('q', text);
  url.searchParams.set('lat', ref.lat.toFixed(2)); // coarse bias only: ~1 km is enough, keeps the position vague
  url.searchParams.set('lon', ref.lng.toFixed(2));
  url.searchParams.set('limit', '8');
  url.searchParams.set('bbox', photonBbox(city().bbox));
  url.searchParams.set('lang', pl);
  const ctl = new AbortController();
  const onAbort = () => ctl.abort();
  if (signal?.aborted) throw abortError();
  signal?.addEventListener('abort', onAbort, { once: true });
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const r = await fetch(url, { signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    const features = j.features || [];
    cache.set(key, { at: Date.now(), features });
    if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
    return features;
  } catch (e) {
    if (signal?.aborted) throw abortError();
    throw e;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

// At most two requests per search. The second runs only when the first gave no usable place (with a number: no sure
// spot):
//   Greek + number  → the street without the number (usually cached: it was typed just before) and the number's spot
//                     from our file; when that is not sure, as typed: an exact house, else that spot, else the street
//   Latin + number  → the same, in Greek letters
//   Latin, no number → as typed (keeps "Lidl", "Jumbo"), then in Greek letters
//   Greek, no number → as typed only
async function photon(q, near, signal) {
  const ref = near || city().center;
  const qNum = queryNumber(q);
  const greek = latinToGreek(q);
  const normal = (features) => features.map((f) => mapPhoton(f, { queryNumber: qNum })).filter(Boolean);
  const first = qNum && greek ? greek : q;
  const street = qNum ? await fetchFeatures(stripNumber(first), ref, signal) : [];
  const spot = qNum ? await numberPlace(street, qNum) : [];
  if (spot.length && !spot[0].approx) return spot;
  const places = normal(await fetchFeatures(first, ref, signal));
  if (qNum && !places.some((p) => !p.approx)) {
    return spot.length || places.length ? [...spot, ...places] : streetPlace(street);
  }
  if (places.length) return places;
  if (greek) return normal(await fetchFeatures(greek, ref, signal));
  return places;
}

// Abortable. Rejects with AbortError only when `signal` aborts; network trouble just yields local results
// (the returned array has `.offline = true` so the UI can say so).
export async function searchPlaces(q, { near, signal, data, limit = 8 } = {}) {
  q = String(q || '').trim();
  if (q.length < 2) return [];
  const d = data || (await getData().catch(() => null));
  if (signal?.aborted) throw abortError();
  const local = d ? stopPlaces(d, q, { near, limit: 4 }) : [];
  const own = await ownPlaces(q, { near });
  if (signal?.aborted) throw abortError();
  let remote = [], offline = false;
  if (q.length >= 3 && !own[0]?.done) {
    try { remote = await photon(q, near, signal); } catch (e) { if (isAbort(e)) throw e; offline = true; remote = own.length ? [] : await typedPlace(q); }
  }
  const landmarks = await ownLandmarks(q, { near, stops: d?.stops });
  const extra = queryNumber(q) ? [] : matchPlaces(await loadPlaces(), q, near || city().center);
  if (signal?.aborted) throw abortError();
  const places = rankExact(q, mergePlaces(local, joinLandmarks(landmarks, addExtra(joinPlaces(own, remote), extra, q, d?.stops)))).slice(0, limit);
  places.offline = offline;
  return places;
}

// TEL-302: the places to show under «Τόποι» when `stops` are already shown under «Στάσεις». A stop place is
// dropped when its code or its name (both sides of a road share it) is already there; then the list is cut,
// so a duplicate never takes a slot.
export function withoutShownStops(places, stops, limit = 6) {
  const codes = new Set(stops.map((s) => String(s.code)));
  const keys = new Set(stops.map((s) => s.key));
  return places.filter((p) => !(p.kind === 'stop' && (codes.has(String(p.stopCode)) || keys.has(p.stopKey)))).slice(0, limit);
}

// TEL-161: a Photon place whose name is the query (or starts with it) gets `exact: true` and goes before the
// stops that only look like it ("Άγιος Ανδρέας" the church before the stop "Νοσ. Άγιος Ανδρέας"), so the
// limit never cuts it. Approximate places (street fallback) never count as exact. Order is otherwise kept.
export function rankExact(q, places) {
  const k = searchKey(q);
  const marked = places.map((p) => (k && p.kind === 'place' && !p.approx && searchKey(p.name).startsWith(k) ? { ...p, exact: true } : p));
  return [...marked.filter((p) => p.exact), ...marked.filter((p) => !p.exact)];
}
