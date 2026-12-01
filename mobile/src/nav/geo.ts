/**
 * Navigation math used while following a route with GPS (FR-8, FR-9). Pure functions, no React,
 * so they can be tested with `npm test` (scripts/test-nav.mjs).
 *
 * Coordinates are [lat, lng] pairs, the same as the backend's route polylines.
 */

export type Pt = [number, number];

export interface ManeuverLike {
  type: string;
  modifier?: string | null;
  text: string;
  lat: number;
  lng: number;
  distance_m: number;
  along_m: number;
}

export interface RouteLike {
  mode: 'drive' | 'walk';
  distance_m: number;
  duration_min: number;
  polyline: Pt[];
  maneuvers: ManeuverLike[];
}

/** A route with precomputed distances so each GPS update is cheap. */
export interface PreparedRoute {
  route: RouteLike;
  cum: number[];        // distance along the polyline at each vertex (m)
  total: number;        // polyline length (m)
  maneuverAt: number[]; // distance along the polyline where each maneuver happens (m)
  metersPerMin: number; // average speed of this route
}

export interface Progress {
  index: number;      // segment index (polyline[index] -> polyline[index + 1])
  along: number;      // metres travelled along the route
  offRoute: number;   // metres from the route line
  snapped: Pt;        // closest point on the route
  bearing: number;    // direction of the route at that point
}

export interface NavUpdate {
  progress: Progress;
  remainingM: number;
  remainingMin: number;
  /** index of the next maneuver ahead of us (the one to show in the banner) */
  next: number;
  distanceToNextM: number;
  arrived: boolean;
  offRoute: boolean;
}

const R = 6371000;
const rad = (d: number) => (d * Math.PI) / 180;

export function haversine(a: Pt, b: Pt): number {
  const dLat = rad(b[0] - a[0]);
  const dLng = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function bearing(a: Pt, b: Pt): number {
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

/** Closest point to p on segment a-b, as (t along the segment, distance m, point). Local flat projection. */
function projectOnSegment(p: Pt, a: Pt, b: Pt): { t: number; d: number; pt: Pt } {
  const kx = Math.cos(rad(p[0]));
  const ax = (a[1] - p[1]) * kx, ay = a[0] - p[0];
  const bx = (b[1] - p[1]) * kx, by = b[0] - p[0];
  const dx = bx - ax, dy = by - ay;
  const L2 = dx * dx + dy * dy;
  const t = L2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L2));
  const px = ax + t * dx, py = ay + t * dy;
  return { t, d: Math.hypot(px, py) * 111195, pt: [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])] };
}

export function prepareRoute(route: RouteLike): PreparedRoute {
  const poly = route.polyline;
  const cum = [0];
  for (let i = 1; i < poly.length; i++) cum.push(cum[i - 1] + haversine(poly[i - 1], poly[i]));
  const total = cum[cum.length - 1] || 0;
  // place every maneuver on the polyline (searching forward, so loops don't confuse it)
  const maneuverAt: number[] = [];
  let from = 0;
  for (const m of route.maneuvers) {
    if (m.type === 'arrive') { maneuverAt.push(total); continue; }
    const pr = projectFrom({ poly, cum }, [m.lat, m.lng], from, poly.length);
    maneuverAt.push(pr.along);
    from = pr.index;
  }
  for (let i = 1; i < maneuverAt.length; i++) maneuverAt[i] = Math.max(maneuverAt[i], maneuverAt[i - 1]);
  const metersPerMin = route.duration_min > 0 ? Math.max(total, route.distance_m) / route.duration_min
    : route.mode === 'drive' ? 500 : 80;
  return { route, cum, total, maneuverAt, metersPerMin };
}

function projectFrom(r: { poly: Pt[]; cum: number[] }, p: Pt, from: number, to: number): Progress {
  const { poly, cum } = r;
  if (poly.length < 2) return { index: 0, along: 0, offRoute: poly.length ? haversine(p, poly[0]) : 0, snapped: poly[0] ?? p, bearing: 0 };
  let best: Progress | null = null;
  const end = Math.min(poly.length - 1, to);
  for (let i = Math.max(0, from); i < end; i++) {
    const s = projectOnSegment(p, poly[i], poly[i + 1]);
    // prefer the earliest segment on ties so we don't skip ahead on routes that double back
    if (!best || s.d < best.offRoute - 0.5) {
      best = { index: i, along: cum[i] + s.t * (cum[i + 1] - cum[i]), offRoute: s.d, snapped: s.pt, bearing: bearing(poly[i], poly[i + 1]) };
    }
  }
  return best!;
}

/**
 * Where are we on the route? Searches a window ahead of the last known position first (fast, and it
 * keeps progress moving forward), then the whole route if we seem to be off it.
 */
export function locate(pr: PreparedRoute, p: Pt, last?: Progress | null): Progress {
  const poly = pr.route.polyline;
  const r = { poly, cum: pr.cum };
  if (last) {
    const near = projectFrom(r, p, last.index - 2, last.index + 40);
    if (near.offRoute < 25) return near;
  }
  return projectFrom(r, p, 0, poly.length);
}

export function update(pr: PreparedRoute, p: Pt, accuracy: number | null | undefined, last?: Progress | null): NavUpdate {
  const progress = locate(pr, p, last);
  const remainingM = Math.max(0, pr.total - progress.along);
  let next = pr.maneuverAt.findIndex((at) => at > progress.along + 3);
  if (next < 0) next = pr.route.maneuvers.length - 1;
  const distanceToNextM = Math.max(0, pr.maneuverAt[next] - progress.along);
  const isDrive = pr.route.mode === 'drive';
  const dest = pr.route.polyline[pr.route.polyline.length - 1];
  const arriveRadius = isDrive ? 35 : 18;
  const arrived = remainingM < arriveRadius || (dest !== undefined && haversine(p, dest) < arriveRadius);
  const acc = Math.min(Math.max(accuracy ?? 10, 5), 60);
  const offRoute = !arrived && progress.offRoute > (isDrive ? 45 : 30) + acc * 0.5;
  return {
    progress, remainingM, remainingMin: remainingM / pr.metersPerMin, next, distanceToNextM, arrived, offRoute,
  };
}

/** The part of the route still ahead (from the snapped point) and the part already travelled. */
export function splitAt(pr: PreparedRoute, progress: Progress | null): { done: Pt[]; ahead: Pt[] } {
  const poly = pr.route.polyline;
  if (!progress) return { done: [], ahead: poly };
  return {
    done: [...poly.slice(0, progress.index + 1), progress.snapped],
    ahead: [progress.snapped, ...poly.slice(progress.index + 1)],
  };
}

/** Evenly spaced points along a polyline, `stepM` metres apart (for the simulated drive / walk). */
export function pointsAlong(poly: Pt[], stepM: number): Pt[] {
  if (poly.length < 2) return poly.slice();
  const out: Pt[] = [poly[0]];
  let carry = 0;
  for (let i = 1; i < poly.length; i++) {
    const a = poly[i - 1], b = poly[i];
    const len = haversine(a, b);
    let d = stepM - carry;
    while (d <= len) {
      const t = d / len;
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
      d += stepM;
    }
    carry = len - (d - stepM);
  }
  const last = poly[poly.length - 1];
  if (haversine(out[out.length - 1], last) > 0.5) out.push(last);
  return out;
}

/** US-style distances, same rules as the backend: feet under ~0.1 mile, then miles. */
export function fmtDistance(m: number): string {
  if (m < 161) return `${Math.max(10, Math.round((m * 3.28084) / 10) * 10)} ft`;
  const mi = m / 1609.344;
  return mi < 10 ? `${mi.toFixed(1)} mi` : `${Math.round(mi)} mi`;
}

export function fmtMinutes(min: number): string {
  if (min < 1) return '<1 min';
  if (min < 60) return `${Math.round(min)} min`;
  const h = Math.floor(min / 60);
  return `${h} h ${Math.round(min - h * 60)} min`;
}

/** Arrow for a maneuver banner. */
export function maneuverIcon(type: string, modifier?: string | null): string {
  if (type === 'arrive') return '🏁';
  if (type === 'depart') return '⬆';
  switch (modifier) {
    case 'left': return '⬅';
    case 'right': return '➡';
    case 'slight left': return '↖';
    case 'slight right': return '↗';
    case 'sharp left': return '↙';
    case 'sharp right': return '↘';
    case 'uturn': return '↩';
    default: return '⬆';
  }
}

/** "In 400 ft, turn left onto Highland St" style phrasing for the banner. */
export function bannerText(m: ManeuverLike | undefined, distanceM: number): { distance: string; text: string } {
  if (!m) return { distance: '', text: '' };
  if (m.type === 'arrive') return { distance: distanceM < 20 ? 'Now' : fmtDistance(distanceM), text: m.text };
  return { distance: distanceM < 15 ? 'Now' : fmtDistance(distanceM), text: m.text };
}
