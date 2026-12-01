import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Vibration } from 'react-native';

import { api } from '../api/client';
import type { DestType, Route, TravelMode } from '../api/types';
import { bearing, type NavUpdate, pointsAlong, type PreparedRoute, prepareRoute, type Progress, type Pt, update } from '../nav/geo';
import { useApp } from './AppContext';

/**
 * Live turn-by-turn navigation (FR-8 driving, FR-9 walking, FR-11, FR-21, FR-23, FR-27).
 *
 * A navigation session follows one or two legs: drive to a parking lot, then (after "I parked") walk to the
 * building entrance. Every GPS fix is matched to the route to find the next instruction, the distance to it,
 * time left and whether you've arrived. If you leave the route the app asks the server for a new one from
 * where you are. "Simulate" moves a simulated position along the route so the whole flow can be demoed
 * anywhere (TR-66).
 */

export interface NavDestination {
  type: DestType;
  id?: string | null;
  lat: number;
  lng: number;
  name: string;
}

export interface NavLeg {
  mode: TravelMode;
  route: Route;
  prepared: PreparedRoute;
  dest: NavDestination;
  accessible: boolean;
  /** set when this leg drives to a parking lot (offers "save parking spot" on arrival) */
  lotId?: string;
}

/** What to do after parking: walk to this building. */
export interface ThenWalk {
  buildingId: string;
  name: string;
}

export interface StartOptions {
  route: Route;
  dest?: NavDestination;
  accessible?: boolean;
  lotId?: string;
  then?: ThenWalk;
  simulate?: boolean;
}

type Phase = 'navigating' | 'rerouting' | 'arrived';

interface NavState {
  active: boolean;
  leg: NavLeg | null;
  legNumber: number;
  legCount: number;
  phase: Phase;
  nav: NavUpdate | null;
  then: ThenWalk | null;
  follow: boolean;
  simulating: boolean;
  parkedSaved: boolean;
  lastReroute: string | null;
  start: (o: StartOptions) => void;
  stop: () => void;
  setFollow: (on: boolean) => void;
  simulate: (on: boolean) => void;
  /** After arriving at the lot: optionally save the spot, then start walking to the building. */
  continueOnFoot: (savePark: boolean) => Promise<void>;
  saveParkingHere: () => Promise<void>;
  reroute: () => Promise<void>;
  /** FR-11: the lot we're driving to filled up - drive to the best alternative instead. Returns its name. */
  switchLot: () => Promise<string | null>;
}

const Ctx = createContext<NavState | null>(null);

function destFromRoute(route: Route): NavDestination {
  const d = route.destination;
  const end = route.polyline[route.polyline.length - 1];
  return d ? { type: d.type, id: d.id, lat: d.lat, lng: d.lng, name: d.name }
    : { type: 'point', lat: end[0], lng: end[1], name: 'your destination' };
}

export function NavProvider({ children }: { children: React.ReactNode }) {
  const { location, locationSource, setSimulatedLocation, setLocationSource, setHighAccuracy, user } = useApp();
  const [leg, setLeg] = useState<NavLeg | null>(null);
  const [legNumber, setLegNumber] = useState(1);
  const [legCount, setLegCount] = useState(1);
  const [phase, setPhase] = useState<Phase>('navigating');
  const [nav, setNav] = useState<NavUpdate | null>(null);
  const [then, setThen] = useState<ThenWalk | null>(null);
  const [follow, setFollow] = useState(true);
  const [simulating, setSimulating] = useState(false);
  const [parkedSaved, setParkedSaved] = useState(false);
  const [lastReroute, setLastReroute] = useState<string | null>(null);

  const lastProgress = useRef<Progress | null>(null);
  const offCount = useRef(0);
  const lastRerouteAt = useRef(0);
  const rerouting = useRef(false);
  const lastBuzzFor = useRef(-1);
  const simTimer = useRef<ReturnType<typeof setInterval> | null>(null);
  const sourceBeforeSim = useRef<string | null>(null);
  const locRef = useRef(location);
  useEffect(() => { locRef.current = location; }, [location]);

  const makeLeg = useCallback((route: Route, dest?: NavDestination, accessible?: boolean, lotId?: string): NavLeg => ({
    mode: route.mode,
    route,
    prepared: prepareRoute(route),
    dest: dest ?? destFromRoute(route),
    accessible: accessible ?? route.accessible ?? !!user?.accessible_routing,
    lotId,
  }), [user?.accessible_routing]);

  const stopSim = useCallback(() => {
    if (simTimer.current) clearInterval(simTimer.current);
    simTimer.current = null;
    setSimulating(false);
  }, []);

  /** Move a simulated position along the current leg, fast enough for a demo (about 25-35 s per leg). */
  const runSim = useCallback((l: NavLeg) => {
    if (simTimer.current) clearInterval(simTimer.current);
    const from = lastProgress.current;
    const poly = l.route.polyline as Pt[];
    const remaining: Pt[] = from ? [from.snapped, ...poly.slice(from.index + 1)] : poly;
    const total = Math.max(l.prepared.total - (from?.along ?? 0), 1);
    const step = Math.max(l.mode === 'drive' ? 12 : 3, total / 70);
    const pts = pointsAlong(remaining, step);
    let i = 0;
    if (sourceBeforeSim.current == null) sourceBeforeSim.current = locationSource === 'simulated' ? null : locationSource;
    setSimulating(true);
    simTimer.current = setInterval(() => {
      if (i >= pts.length) { stopSim(); return; }
      const p = pts[i];
      const nxt = pts[Math.min(i + 1, pts.length - 1)];
      const prev = pts[Math.max(i - 1, 0)];
      setSimulatedLocation({
        lat: p[0], lng: p[1], label: 'Simulated trip', accuracy: 5,
        heading: bearing(i + 1 < pts.length ? p : prev, i + 1 < pts.length ? nxt : p),
        speed: (step / 0.4),
      });
      i += 1;
    }, 400);
  }, [locationSource, setSimulatedLocation, stopSim]);

  const start = useCallback((o: StartOptions) => {
    const l = makeLeg(o.route, o.dest, o.accessible, o.lotId);
    lastProgress.current = null;
    offCount.current = 0;
    lastBuzzFor.current = -1;
    setLeg(l);
    setThen(o.then ?? null);
    setLegNumber(1);
    setLegCount(o.then ? 2 : 1);
    setPhase('navigating');
    setNav(null);
    setFollow(true);
    setParkedSaved(false);
    setLastReroute(null);
    setHighAccuracy(true);
    if (o.simulate) runSim(l);
  }, [makeLeg, runSim, setHighAccuracy]);

  const stop = useCallback(() => {
    stopSim();
    setLeg(null);
    setNav(null);
    setThen(null);
    setPhase('navigating');
    setHighAccuracy(false);
    lastProgress.current = null;
    // a demo trip ends: go back to whatever location source was in use before (usually phone GPS)
    const back = sourceBeforeSim.current;
    sourceBeforeSim.current = null;
    if (back) setLocationSource(back).catch(() => undefined);
  }, [setHighAccuracy, setLocationSource, stopSim]);

  const reroute = useCallback(async () => {
    const here = locRef.current;
    if (!leg || !here || rerouting.current) return;
    rerouting.current = true;
    lastRerouteAt.current = Date.now();
    setPhase('rerouting');
    try {
      const d = leg.dest;
      const r = await api.directions(leg.mode, here, d.type, d.id ?? undefined, leg.accessible,
        d.type === 'point' ? { lat: d.lat, lng: d.lng, label: d.name } : undefined);
      lastProgress.current = null;
      offCount.current = 0;
      setLeg((cur) => (cur ? { ...cur, route: r, prepared: prepareRoute(r) } : cur));
      setLastReroute(new Date().toISOString());
      setPhase('navigating');
    } catch {
      setPhase('navigating'); // keep the old route; we'll try again if still off route
    } finally {
      rerouting.current = false;
    }
  }, [leg]);

  // ---- every new position: progress, next instruction, off-route, arrival ---------------------------
  useEffect(() => {
    if (!leg || !location || phase === 'arrived') return;
    const u = update(leg.prepared, [location.lat, location.lng], location.accuracy, lastProgress.current);
    lastProgress.current = u.progress;
    setNav(u);
    if (u.arrived) {
      stopSim();
      setPhase('arrived');
      Vibration.vibrate([0, 120, 80, 120]);
      return;
    }
    // a short buzz when you reach a turn
    if (u.distanceToNextM < (leg.mode === 'drive' ? 40 : 12) && lastBuzzFor.current !== u.next) {
      lastBuzzFor.current = u.next;
      Vibration.vibrate(80);
    }
    if (u.offRoute && !simulating) {
      offCount.current += 1;
      if (offCount.current >= 3 && Date.now() - lastRerouteAt.current > 8000) reroute();
    } else {
      offCount.current = 0;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location, leg]);

  const saveParkingHere = useCallback(async () => {
    const here = locRef.current;
    if (!leg) return;
    const end = leg.route.polyline[leg.route.polyline.length - 1];
    const spot = here ?? { lat: end[0], lng: end[1] };
    await api.saveParking({ lat: spot.lat, lng: spot.lng, lot_id: leg.lotId });
    setParkedSaved(true);
  }, [leg]);

  const continueOnFoot = useCallback(async (savePark: boolean) => {
    if (!leg || !then) return;
    const wasSimulating = sourceBeforeSim.current != null || locationSource === 'simulated';
    if (savePark && !parkedSaved) await saveParkingHere();
    const here = locRef.current;
    const end = leg.route.polyline[leg.route.polyline.length - 1];
    const origin = here ?? { lat: end[0], lng: end[1] };
    const r = await api.directions('walk', origin, 'building', then.buildingId, leg.accessible);
    const next = makeLeg(r, undefined, leg.accessible);
    lastProgress.current = null;
    offCount.current = 0;
    lastBuzzFor.current = -1;
    setLeg(next);
    setThen(null);
    setLegNumber(2);
    setPhase('navigating');
    setNav(null);
    setFollow(true);
    if (wasSimulating) runSim(next);
  }, [leg, then, locationSource, parkedSaved, saveParkingHere, makeLeg, runSim]);

  const switchLot = useCallback(async (): Promise<string | null> => {
    const here = locRef.current;
    if (!leg?.lotId || !here) return null;
    const alts = await api.alternatives(leg.lotId, then?.buildingId);
    const best = alts.recommendations[0];
    if (!best) return null;
    const r = await api.directions('drive', here, 'lot', best.lot_id);
    const wasSim = simTimer.current != null;
    const next = makeLeg(r, { type: 'lot', id: best.lot_id, lat: best.lat, lng: best.lng, name: best.name }, leg.accessible, best.lot_id);
    lastProgress.current = null;
    offCount.current = 0;
    setLeg(next);
    setPhase('navigating');
    setNav(null);
    if (wasSim) runSim(next);
    return best.name;
  }, [leg, then, makeLeg, runSim]);

  const simulate = useCallback((on: boolean) => {
    if (!leg) return;
    if (on) runSim(leg); else stopSim();
  }, [leg, runSim, stopSim]);

  useEffect(() => () => { if (simTimer.current) clearInterval(simTimer.current); }, []);
  // logging out ends navigation
  useEffect(() => { if (!user && leg) stop(); }, [user, leg, stop]);

  const value = useMemo<NavState>(() => ({
    active: !!leg, leg, legNumber, legCount, phase, nav, then, follow, simulating, parkedSaved, lastReroute,
    start, stop, setFollow, simulate, continueOnFoot, saveParkingHere, reroute, switchLot,
  }), [leg, legNumber, legCount, phase, nav, then, follow, simulating, parkedSaved, lastReroute, start, stop,
    simulate, continueOnFoot, saveParkingHere, reroute, switchLot]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useNav(): NavState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useNav must be used inside NavProvider');
  return v;
}
