import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Location from 'expo-location';
import * as SecureStore from 'expo-secure-store';
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Platform } from 'react-native';

import { api, setToken } from '../api/client';
import { requestNotificationPermission, showLocalNotification } from '../notify';
import type {
  Building, Bundle, CampusEvent, LatLng, Lot, Meta, PermitType, ProfileChanges, RecommendResult, Recommendation, Route,
  Session, User,
} from '../api/types';

const TOKEN_KEY = 'unt_parking_token';
const BUNDLE_KEY = 'unt_parking_bundle_v1';
const LOCATION_SOURCE_KEY = 'unt_parking_location_source_v2';
const LOT_POLL_MS = 10_000; // TR-24: availability refresh well within 60 s
const NOTIF_POLL_MS = 15_000;

/** A position with the extra details GPS gives us (TR-19). */
export interface GpsFix extends LatLng {
  /** metres, 68% confidence radius */
  accuracy?: number | null;
  /** direction of travel or of the phone's compass, degrees from north */
  heading?: number | null;
  /** metres per second */
  speed?: number | null;
  /** when the fix was taken (ms since epoch) */
  at?: number;
}

/**
 * off: not started · requesting: asking permission · searching: waiting for the first fix ·
 * active: fixes arriving · denied: permission refused · services_off: Location Services disabled ·
 * error: something else went wrong
 */
export type GpsStatus = 'off' | 'requesting' | 'searching' | 'active' | 'denied' | 'services_off' | 'error';

/** Simulated GPS positions for demos (TR-66). */
export const LOCATION_PRESETS: Record<string, LatLng> = {
  home: { lat: 33.185, lng: -97.115, label: 'Apartment (South Denton)' },
  union: { lat: 33.211, lng: -97.147, label: 'University Union' },
  welch: { lat: 33.2142, lng: -97.1524, label: 'Welch Street Lot' },
  discovery: { lat: 33.2539, lng: -97.1528, label: 'Discovery Park' },
};

export type Tab = 'map' | 'plan' | 'schedule' | 'parked' | 'alerts' | 'profile';

export interface Destination {
  buildingId: string;
  room?: string | null;
  label?: string;
}

export interface Trip {
  result: RecommendResult;
  chosen: Recommendation;
  drive: Route | null;
  walk: Route | null;
}

interface AppState {
  ready: boolean;
  user: User | null;
  meta: Meta | null;
  bundle: Bundle | null;
  buildings: Building[];
  lots: Lot[];
  /** FR-19: closures and game days happening now or in the next week. */
  events: CampusEvent[];
  lastUpdated: string | null;
  offline: boolean;
  favorites: { lots: string[]; buildings: string[] };
  /** Current position: phone GPS, a demo preset, or a simulated trip. */
  location: GpsFix | null;
  /** 'device' = phone GPS, a LOCATION_PRESETS key, or 'simulated' (moving along a route in a demo). */
  locationSource: 'device' | string;
  gpsStatus: GpsStatus;
  gpsMessage: string | null;
  /** Compass heading of the phone (degrees), when the phone has a compass. */
  compassHeading: number | null;
  unread: number;
  tab: Tab;
  trip: Trip | null;
  focusLotId: string | null;
  destination: Destination | null;
  /** Starting point chosen with the map's From selector; null means "my location". */
  tripOrigin: LatLng | null;
  inAppAlert: InAppAlert | null;
  dismissInAppAlert: () => void;
  login: (email: string, password: string) => Promise<void>;
  register: (name: string, email: string, password: string, permit: PermitType) => Promise<void>;
  logout: () => Promise<void>;
  refreshUser: () => Promise<void>;
  updateProfile: (changes: ProfileChanges) => Promise<void>;
  refreshLots: () => Promise<void>;
  refreshMeta: () => Promise<void>;
  toggleFavorite: (kind: 'lot' | 'building', id: string) => Promise<void>;
  setLocationSource: (source: 'device' | string) => Promise<void>;
  setSimulatedLocation: (loc: GpsFix) => void;
  /** Fastest, most accurate GPS updates while navigating (uses more battery). */
  setHighAccuracy: (on: boolean) => void;
  setTab: (tab: Tab) => void;
  setTrip: (trip: Trip | null) => void;
  setFocusLotId: (id: string | null) => void;
  setDestination: (d: Destination | null) => void;
  setTripOrigin: (o: LatLng | null) => void;
  setUnread: (n: number) => void;
}

const Ctx = createContext<AppState | null>(null);

export interface InAppAlert {
  id: number;
  title: string;
  body: string;
  data: Record<string, string | null>;
}

async function saveToken(token: string | null) {
  try {
    if (Platform.OS === 'web') return;
    if (token) await SecureStore.setItemAsync(TOKEN_KEY, token);
    else await SecureStore.deleteItemAsync(TOKEN_KEY);
  } catch {
    // secure storage unavailable - user will just log in again
  }
}

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [ready, setReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [lots, setLots] = useState<Lot[]>([]);
  const [lastUpdated, setLastUpdated] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [favorites, setFavorites] = useState<{ lots: string[]; buildings: string[] }>({ lots: [], buildings: [] });
  const [location, setLocation] = useState<GpsFix | null>(null);
  const [locationSource, setLocationSourceState] = useState<'device' | string>('device');
  const [gpsStatus, setGpsStatus] = useState<GpsStatus>('off');
  const [gpsMessage, setGpsMessage] = useState<string | null>(null);
  const [compassHeading, setCompassHeading] = useState<number | null>(null);
  const [unread, setUnread] = useState(0);
  const [tab, setTab] = useState<Tab>('map');
  const [trip, setTrip] = useState<Trip | null>(null);
  const [focusLotId, setFocusLotId] = useState<string | null>(null);
  const [destination, setDestination] = useState<Destination | null>(null);
  const [tripOrigin, setTripOrigin] = useState<LatLng | null>(null);
  const [inAppAlert, setInAppAlert] = useState<InAppAlert | null>(null);
  const dismissInAppAlert = useCallback(() => setInAppAlert(null), []);
  const seenNotifIds = useRef<Set<number>>(new Set());
  const watchSub = useRef<Location.LocationSubscription | null>(null);
  const headingSub = useRef<Location.LocationSubscription | null>(null);
  const gpsGen = useRef(0); // bumps whenever GPS is (re)started or stopped, so late callbacks are ignored
  const lastHeading = useRef<{ v: number; t: number } | null>(null);
  const sourceRef = useRef<'device' | string>('device');
  const highAccuracyRef = useRef(false);

  // ---- offline cache (FR-29) ----------------------------------------------
  const loadCache = useCallback(async () => {
    try {
      const raw = await AsyncStorage.getItem(BUNDLE_KEY);
      if (raw) {
        const cached = JSON.parse(raw) as Bundle;
        setBundle(cached);
        setLots(cached.lots);
        setLastUpdated(cached.generated_at);
      }
    } catch {
      // ignore broken cache
    }
  }, []);

  const refreshMeta = useCallback(async () => {
    try {
      setMeta(await api.meta());
    } catch {
      /* offline */
    }
  }, []);

  const loadBundle = useCallback(async (permit?: User['permit']) => {
    try {
      const b = await api.bundle(permit);
      setBundle(b);
      setLots(b.lots);
      setLastUpdated(b.generated_at);
      setOffline(false);
      AsyncStorage.setItem(BUNDLE_KEY, JSON.stringify(b)).catch(() => undefined);
    } catch {
      setOffline(true);
    }
  }, []);

  const refreshLots = useCallback(async () => {
    try {
      const [l, m, ev] = await Promise.all([api.lots(user?.permit), api.meta(), api.upcomingEvents()]);
      setLots(l);
      setMeta(m);
      setLastUpdated(m.clock.now);
      setOffline(false);
      setBundle((b) => {
        if (!b) return b;
        const updated = { ...b, lots: l, events: ev, generated_at: m.clock.now };
        AsyncStorage.setItem(BUNDLE_KEY, JSON.stringify(updated)).catch(() => undefined);
        return updated;
      });
    } catch {
      setOffline(true);
    }
  }, [user?.permit]);

  // ---- auth (FR-1) ----------------------------------------------------------
  const afterLogin = useCallback(async (u: User) => {
    setUser(u);
    startLocationRef.current?.();
    await Promise.all([loadBundle(u.permit), refreshMeta()]);
    try {
      setFavorites(await api.favorites());
    } catch {
      /* offline */
    }
  }, [loadBundle, refreshMeta]);

  useEffect(() => {
    (async () => {
      await loadCache();
      try {
        const token = Platform.OS === 'web' ? null : await SecureStore.getItemAsync(TOKEN_KEY);
        if (token) {
          setToken(token);
          await afterLogin(await api.me());
        }
      } catch {
        setToken(null);
      } finally {
        setReady(true);
      }
      requestNotificationPermission().catch(() => undefined);
    })();
  }, [afterLogin, loadCache]);

  const startSession = useCallback(async ({ token, user: u }: Session) => {
    setToken(token);
    await saveToken(token);
    await afterLogin(u);
  }, [afterLogin]);

  const login = useCallback(async (email: string, password: string) => {
    await startSession(await api.login(email, password));
  }, [startSession]);

  const register = useCallback(async (name: string, email: string, password: string, permit: PermitType) => {
    await startSession(await api.register(name, email, password, permit));
  }, [startSession]);

  const logout = useCallback(async () => {
    setToken(null);
    await saveToken(null);
    stopGpsRef.current?.();
    setUser(null);
    setTrip(null);
    setDestination(null);
    setTripOrigin(null);
    setTab('map');
    seenNotifIds.current = new Set();
  }, []);

  const refreshUser = useCallback(async () => {
    const u = await api.me();
    setUser(u);
    await loadBundle(u.permit);
  }, [loadBundle]);

  /** FR-15: save profile changes; a new pass reloads lots so the map re-checks which ones are valid. */
  const updateProfile = useCallback(async (changes: ProfileChanges) => {
    const u = await api.updateMe(changes);
    setUser(u);
    if (changes.permit) await loadBundle(u.permit);
  }, [loadBundle]);

  /** FR-28: the star fills in right away; the server's answer (or the old list on error) follows. */
  const toggleFavorite = useCallback(async (kind: 'lot' | 'building', id: string) => {
    const key = kind === 'lot' ? 'lots' : 'buildings';
    const before = favorites;
    const on = !before[key].includes(id);
    setFavorites({ ...before, [key]: on ? [...before[key], id] : before[key].filter((x) => x !== id) });
    try {
      setFavorites(await api.setFavorite(kind, id, on));
    } catch (e) {
      setFavorites(before);
      throw e;
    }
  }, [favorites]);

  // ---- location: phone GPS (default) or a simulated preset (TR-19, TR-66) -------
  const stopGps = useCallback(() => {
    gpsGen.current += 1;
    watchSub.current?.remove();
    headingSub.current?.remove();
    watchSub.current = null;
    headingSub.current = null;
  }, []);

  const applyFix = useCallback((pos: Location.LocationObject) => {
    const c = pos.coords;
    const moving = c.speed != null && c.speed > 1.2;
    setLocation({
      lat: c.latitude, lng: c.longitude, label: 'My location',
      accuracy: c.accuracy ?? null,
      // direction of travel from GPS when moving; otherwise the compass heading fills in (see below)
      heading: moving && c.heading != null && c.heading >= 0 ? c.heading : null,
      speed: c.speed ?? null,
      at: pos.timestamp,
    });
    setGpsStatus('active');
    setGpsMessage(null);
  }, []);

  /** Start (or restart) phone GPS. Falls back to the demo home location if GPS can't be used. */
  const startGps = useCallback(async (): Promise<boolean> => {
    stopGps();
    const gen = gpsGen.current;
    const fallBack = (status: GpsStatus, message: string) => {
      if (gen !== gpsGen.current) return;
      setGpsStatus(status);
      setGpsMessage(message);
      sourceRef.current = 'home';
      setLocationSourceState('home');
      setLocation(LOCATION_PRESETS.home);
    };
    // a restart (e.g. switching to navigation accuracy) keeps showing "active" instead of flickering
    const restarting = gpsStatusRef.current === 'active';
    try {
      if (!restarting) setGpsStatus('requesting');
      const servicesOn = await Location.hasServicesEnabledAsync().catch(() => true);
      if (!servicesOn) {
        fallBack('services_off', 'Location Services are turned off on this phone. Using a simulated location.');
        return false;
      }
      let perm = await Location.getForegroundPermissionsAsync();
      if (perm.status !== 'granted') perm = await Location.requestForegroundPermissionsAsync();
      if (gen !== gpsGen.current) return false;
      if (perm.status !== 'granted') {
        fallBack('denied', perm.canAskAgain
          ? 'Location permission was not granted. Using a simulated location.'
          : 'Location is blocked for this app. Allow it in Settings to use GPS. Using a simulated location.');
        return false;
      }
      if (!restarting) setGpsStatus('searching');
      // Show something right away, then get a fresh, accurate fix
      const last = await Location.getLastKnownPositionAsync({ maxAge: 120_000, requiredAccuracy: 300 }).catch(() => null);
      if (last && gen === gpsGen.current) applyFix(last);
      const nav = highAccuracyRef.current;
      const sub = await Location.watchPositionAsync(
        nav
          ? { accuracy: Location.Accuracy.BestForNavigation, distanceInterval: 2, timeInterval: 1000 }
          : { accuracy: Location.Accuracy.High, distanceInterval: 5, timeInterval: 2500 },
        (pos) => { if (gen === gpsGen.current) applyFix(pos); },
      );
      if (gen !== gpsGen.current) { sub.remove(); return false; }
      watchSub.current = sub;
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High })
        .then((pos) => { if (gen === gpsGen.current) applyFix(pos); })
        .catch(() => undefined);
      // Compass: which way the phone is pointing, for the cone on the blue dot
      try {
        const hs = await Location.watchHeadingAsync((h) => {
          if (gen !== gpsGen.current) return;
          const v = h.trueHeading != null && h.trueHeading >= 0 ? h.trueHeading : h.magHeading;
          if (v == null || v < 0) return;
          const now = Date.now();
          const prev = lastHeading.current;
          const diff = prev ? Math.abs(((v - prev.v + 540) % 360) - 180) : 999;
          if (prev && (diff < 6 || now - prev.t < 250)) return; // fewer re-renders
          lastHeading.current = { v, t: now };
          setCompassHeading(v);
        });
        if (gen !== gpsGen.current) hs.remove(); else headingSub.current = hs;
      } catch {
        // no compass (simulator, some Android phones): the cone only shows while moving
      }
      return true;
    } catch (e) {
      fallBack('error', `GPS error: ${(e as Error).message}. Using a simulated location.`);
      return false;
    }
  }, [applyFix, stopGps]);

  const setLocationSource = useCallback(async (source: 'device' | string) => {
    sourceRef.current = source;
    setLocationSourceState(source);
    AsyncStorage.setItem(LOCATION_SOURCE_KEY, source === 'simulated' ? 'device' : source).catch(() => undefined);
    if (source === 'device') {
      const ok = await startGps();
      if (!ok) throw new Error(gpsMessageRef.current ?? 'Could not start GPS. Using a simulated location.');
    } else {
      stopGps();
      setGpsStatus('off');
      setGpsMessage(null);
      setLocation(LOCATION_PRESETS[source] ?? LOCATION_PRESETS.home);
    }
  }, [startGps, stopGps]);

  const gpsMessageRef = useRef<string | null>(null);
  useEffect(() => { gpsMessageRef.current = gpsMessage; }, [gpsMessage]);
  const gpsStatusRef = useRef<GpsStatus>('off');
  useEffect(() => { gpsStatusRef.current = gpsStatus; }, [gpsStatus]);

  /** Used by the simulated drive / walk (TR-66): GPS pauses so it can't pull the position back. */
  const setSimulatedLocation = useCallback((loc: GpsFix) => {
    if (sourceRef.current === 'device') stopGps();
    sourceRef.current = 'simulated';
    setLocationSourceState('simulated');
    setGpsStatus('off');
    setLocation({ ...loc, at: Date.now() });
  }, [stopGps]);

  const setHighAccuracy = useCallback((on: boolean) => {
    if (highAccuracyRef.current === on) return;
    highAccuracyRef.current = on;
    if (sourceRef.current === 'device') startGps().catch(() => undefined);
  }, [startGps]);

  /** After login: use the source the student picked last time (phone GPS the first time). */
  const startLocation = useCallback(async () => {
    const saved = await AsyncStorage.getItem(LOCATION_SOURCE_KEY).catch(() => null);
    const source = saved && (saved === 'device' || LOCATION_PRESETS[saved]) ? saved : 'device';
    sourceRef.current = source;
    setLocationSourceState(source);
    if (source === 'device') await startGps();
    else setLocation(LOCATION_PRESETS[source]);
  }, [startGps]);

  const startLocationRef = useRef<(() => void) | null>(null);
  const stopGpsRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    startLocationRef.current = () => { startLocation().catch(() => undefined); };
    stopGpsRef.current = () => { stopGps(); setGpsStatus('off'); };
  }, [startLocation, stopGps]);

  useEffect(() => () => stopGps(), [stopGps]);

  // Blue-dot heading: direction of travel while moving, otherwise the compass
  const shownLocation = useMemo<GpsFix | null>(() => {
    if (!location) return null;
    if (location.heading != null || locationSource !== 'device') return location;
    return compassHeading != null ? { ...location, heading: compassHeading } : location;
  }, [location, compassHeading, locationSource]);

  // ---- polling --------------------------------------------------------------
  useEffect(() => {
    if (!user) return;
    const id = setInterval(refreshLots, LOT_POLL_MS);
    return () => clearInterval(id);
  }, [user, refreshLots]);

  useEffect(() => {
    if (!user) return;
    let first = true;
    const poll = async () => {
      try {
        const list = await api.notifications();
        setUnread(list.filter((n) => !n.read).length);
        for (const n of list) {
          if (seenNotifIds.current.has(n.id)) continue;
          seenNotifIds.current.add(n.id);
          if (!first && !n.read) {
            // FR-10: phone notification, or an in-app banner where Expo Go can't show one
            const shown = await showLocalNotification(n.title, n.body, n.data);
            if (!shown) setInAppAlert({ id: n.id, title: n.title, body: n.body, data: n.data });
          }
        }
        first = false;
      } catch {
        /* offline */
      }
    };
    poll();
    const id = setInterval(poll, NOTIF_POLL_MS);
    return () => clearInterval(id);
    // Only restart when a different person logs in; profile edits mustn't reset the "already seen" list
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const buildings = useMemo(() => bundle?.buildings ?? [], [bundle?.buildings]);
  const events = useMemo(() => bundle?.events ?? [], [bundle?.events]);

  const value = useMemo<AppState>(() => ({
    ready, user, meta, bundle, buildings, lots, events, lastUpdated, offline, favorites, location: shownLocation,
    locationSource, gpsStatus, gpsMessage, compassHeading, unread, tab, trip, focusLotId, destination, tripOrigin,
    inAppAlert, dismissInAppAlert, login, register, logout, refreshUser, updateProfile, refreshLots, refreshMeta,
    toggleFavorite, setLocationSource, setSimulatedLocation, setHighAccuracy, setTab, setTrip, setFocusLotId,
    setDestination, setTripOrigin, setUnread,
  }), [ready, user, meta, bundle, buildings, lots, events, lastUpdated, offline, favorites, shownLocation,
    locationSource, gpsStatus, gpsMessage, compassHeading, unread, tab, trip, focusLotId, destination, tripOrigin,
    inAppAlert, dismissInAppAlert, login, register, logout, refreshUser, updateProfile, refreshLots, refreshMeta,
    toggleFavorite, setLocationSource, setSimulatedLocation, setHighAccuracy]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useApp(): AppState {
  const v = useContext(Ctx);
  if (!v) throw new Error('useApp must be used inside AppProvider');
  return v;
}
