// Which stop a cold start opens (TEL-365, CLAUDE.md rule 6). Runs on the device only; nothing here is stored or sent.
// In order: the nearest favourite within 2 km of a fix (TEL-481), the nearest stop to it, the first favourite, the last
// stop opened. None: the app stays on home.
import { nearestStops, inArea, haversine } from './geo.js';

export const START_NEAR_M = 800;
export const START_FAV_M = 2000; // a favourite this close beats a nearer stop that is not one (Kostas, TEL-481)
const MAX_ACC_M = 1500; // a coarser fix says too little to pick a stop

export function pickStartStop({ fix = null, favorites = [], recents = [], stops = [], stopByCode }) {
  if (fix && inArea(fix) && !(fix.accuracy > MAX_ACC_M)) {
    let fav = null, favM = START_FAV_M;
    for (const code of favorites) {
      const s = stopByCode.get(String(code));
      if (!s) continue;
      const m = haversine(fix, s);
      if (m <= favM) { fav = String(code); favM = m; }
    }
    if (fav) return fav;
    const [near] = nearestStops(stops, fix, { limit: 1, maxMeters: START_NEAR_M });
    if (near) return String(near.stop.code);
  }
  for (const code of [...favorites, ...recents]) {
    if (stopByCode.has(String(code))) return String(code);
  }
  return null;
}
