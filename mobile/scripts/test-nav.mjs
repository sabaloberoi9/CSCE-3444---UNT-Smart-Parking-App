// Tests for the GPS navigation math in src/nav/geo.ts (FR-8, FR-9).
// Run from the mobile folder:  npm test      (uses the TypeScript compiler already in node_modules)
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const ts = require('typescript');
const src = readFileSync(join(here, '..', 'src', 'nav', 'geo.ts'), 'utf8');
const js = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2020 } }).outputText;
const out = join(mkdtempSync(join(tmpdir(), 'nav-')), 'geo.mjs');
writeFileSync(out, js);
const g = await import(pathToFileURL(out).href);

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); } catch (e) { console.error(`  ✗ ${name}\n    ${e.message}`); process.exitCode = 1; }
}

// An L-shaped walking route: 222 m north along Avenue A, then 186 m east along Oak Street
const A = [33.2100, -97.1500], CORNER = [33.2120, -97.1500], B = [33.2120, -97.1480];
const route = {
  mode: 'walk', distance_m: 408, duration_min: 408 / 80,
  polyline: [A, [33.2110, -97.1500], CORNER, [33.2120, -97.1490], B],
  maneuvers: [
    { type: 'depart', modifier: null, text: 'Head north on Avenue A', lat: A[0], lng: A[1], distance_m: 222, along_m: 0 },
    { type: 'turn', modifier: 'right', text: 'Turn right onto Oak Street', lat: CORNER[0], lng: CORNER[1], distance_m: 186, along_m: 222 },
    { type: 'arrive', modifier: null, text: 'Arrive at GAB', lat: B[0], lng: B[1], distance_m: 0, along_m: 408 },
  ],
};

console.log('navigation math');
test('distance and bearing', () => {
  assert.ok(Math.abs(g.haversine(A, CORNER) - 222.4) < 1);
  assert.ok(Math.abs(g.bearing(A, CORNER) - 0) < 0.5);
  assert.ok(Math.abs(g.bearing(CORNER, B) - 90) < 0.5);
});

const pr = g.prepareRoute(route);
test('maneuvers are placed on the route', () => {
  assert.ok(Math.abs(pr.total - 408) < 3);
  assert.ok(Math.abs(pr.maneuverAt[1] - 222) < 2);
  assert.equal(pr.maneuverAt[2], pr.total);
});

test('at the start the next instruction is the turn', () => {
  const u = g.update(pr, [33.21005, -97.15001], 8, null);
  assert.equal(u.next, 1);
  assert.ok(Math.abs(u.distanceToNextM - 217) < 5, `distance ${u.distanceToNextM}`);
  assert.equal(u.offRoute, false);
  assert.equal(u.arrived, false);
});

test('after the turn the next instruction is arrive, with time left at route speed', () => {
  const u = g.update(pr, [33.21201, -97.1490], 5, null);
  assert.equal(route.maneuvers[u.next].type, 'arrive');
  assert.ok(Math.abs(u.remainingM - 93) < 5);
  assert.ok(Math.abs(u.remainingMin - 93 / 80) < 0.1);
});

test('GPS 80 m away from the route counts as off route', () => {
  assert.equal(g.update(pr, [33.2110, -97.1509], 10, null).offRoute, true);
  assert.equal(g.update(pr, [33.2110, -97.15015], 10, null).offRoute, false);  // 14 m: GPS noise
});

test('poor accuracy widens the off-route tolerance', () => {
  const p = [33.2110, -97.15042]; // ~39 m off
  assert.equal(g.update(pr, p, 5, null).offRoute, true);
  assert.equal(g.update(pr, p, 60, null).offRoute, false);
});

test('arrival is detected near the destination', () => {
  assert.equal(g.update(pr, [33.21199, -97.14812], 6, null).arrived, true);
  assert.equal(g.update(pr, [33.2120, -97.1486], 6, null).arrived, false);
});

test('a simulated walk moves forward and arrives', () => {
  const pts = g.pointsAlong(route.polyline, 10);
  assert.ok(pts.length >= 40 && pts.length <= 43);
  let last = null, prev = -1, arrived = false;
  for (const p of pts) {
    const u = g.update(pr, p, 5, last);
    assert.ok(u.progress.along >= prev - 0.01, 'progress never goes backwards');
    prev = u.progress.along; last = u.progress;
    if (u.arrived) { arrived = true; break; }
  }
  assert.ok(arrived);
});

test('route that doubles back: progress follows the order of travel', () => {
  const out = [[33.2100, -97.1500], [33.2110, -97.1500], [33.2110, -97.1490]];
  const back = [[33.2110, -97.1490], [33.2110, -97.14995], [33.2100, -97.14995]];
  const r = { mode: 'walk', distance_m: 0, duration_min: 5, polyline: [...out, ...back.slice(1)],
    maneuvers: [{ type: 'arrive', modifier: null, text: 'Arrive', lat: 33.2100, lng: -97.14995, distance_m: 0, along_m: 0 }] };
  const p2 = g.prepareRoute(r);
  let last = null;
  for (const p of g.pointsAlong(r.polyline, 8)) last = g.update(p2, p, 5, last).progress;
  assert.ok(last.along > p2.total - 20, `ended at ${last.along} of ${p2.total}`);
});

test('split into travelled and remaining parts', () => {
  const u = g.update(pr, [33.2115, -97.1500], 5, null);
  const { done, ahead } = g.splitAt(pr, u.progress);
  assert.deepEqual(done[0], A);
  assert.deepEqual(ahead[ahead.length - 1], B);
});

test('formatting', () => {
  assert.equal(g.fmtDistance(100), '330 ft');
  assert.equal(g.fmtDistance(1609.344), '1.0 mi');
  assert.equal(g.fmtMinutes(0.5), '<1 min');
  assert.equal(g.fmtMinutes(75), '1 h 15 min');
  assert.equal(g.maneuverIcon('turn', 'left'), '⬅');
  assert.equal(g.bannerText(route.maneuvers[1], 10).distance, 'Now');
});

console.log(`\n${passed} navigation tests passed${process.exitCode ? ' (some FAILED)' : ''}`);
