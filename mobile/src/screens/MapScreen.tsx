import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { api } from '../api/client';
import type { Lot, Outlook, Place, Prediction, RecommendResult, Route, TravelMode } from '../api/types';
import CampusMap, { type CampusMapHandle, type MapMarker, type MapPolygon, type MapPolyline } from '../components/CampusMap';
import { BuildingSheet, LotSheet, PoiSheet, RouteSheet } from '../components/MapSheets';
import NavigationOverlay from '../components/NavigationOverlay';
import { splitAt } from '../nav/geo';
import PlacePicker, { placeKey } from '../components/PlacePicker';
import { Button, Chip, IconButton, Segmented } from '../components/ui';
import { useApp } from '../state/AppContext';
import { useNav } from '../state/NavContext';
import {
  CAMPUS_REGION, colors, INVALID_GRAY, lotKindLabel, radius, shadow, statusColor, statusLabel, timeOf, toLocalIso,
} from '../theme';

const POI_ICONS: Record<string, string> = {
  dining: '🍴', library: '📚', advising: '🧭', bus_stop: '🚌', bike_rack: '🚲', ev_charging: '⚡',
};
const POI_LABELS: Record<string, string> = {
  dining: 'Dining', library: 'Libraries', advising: 'Advising', bus_stop: 'Bus stops', bike_rack: 'Bike racks',
  ev_charging: 'EV charging',
};
const START_COLOR = colors.green;
const DEST_COLOR = colors.danger;
const MODES = [
  { value: 'drive' as const, label: '🚗  Drive' },
  { value: 'walk' as const, label: '🚶  Walk' },
];

type Sheet = { kind: 'lot' | 'building' | 'poi'; id: string } | null;
interface MapRoute { mode: TravelMode; route: Route; from: Place; to: Place }

/**
 * Campus map: live lots (FR-4, FR-5, FR-12), permit filtering (FR-16), From / To navigation selectors with
 * Drive / Walk (FR-3, FR-8, FR-9), building search (FR-20), points of interest (FR-22), favorites (FR-28),
 * event restrictions (FR-19) and lot details with prediction (FR-7) and student reports (FR-13).
 */
export default function MapScreen() {
  const {
    lots, buildings, bundle, events, user, location, favorites, toggleFavorite, trip, focusLotId, setFocusLotId,
    setDestination, setTripOrigin, setTrip, setTab, meta, refreshLots, locationSource, gpsStatus, gpsMessage,
    setLocationSource,
  } = useApp();
  const navi = useNav();
  const [tracking, setTracking] = useState(false); // map follows the blue dot until you drag it
  const mapRef = useRef<CampusMapHandle>(null);
  const [from, setFrom] = useState<Place | null>(null); // null = my location
  const [to, setTo] = useState<Place | null>(null);
  const [mode, setMode] = useState<TravelMode>('drive');
  const [picker, setPicker] = useState<'from' | 'to' | null>(null);
  const [collapsed, setCollapsed] = useState(false);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [route, setRoute] = useState<MapRoute | null>(null);
  const [routing, setRouting] = useState(false);
  const [prediction, setPrediction] = useState<Prediction | null>(null);
  const [forecast, setForecast] = useState<Prediction[]>([]);
  const [outlook, setOutlook] = useState<Outlook | null>(null);
  const [alts, setAlts] = useState<RecommendResult | null>(null);
  const [poiFilter, setPoiFilter] = useState<string[]>([]);
  const [validOnly, setValidOnly] = useState(false);
  const [reporting, setReporting] = useState(false);

  const accessible = !!user?.accessible_routing;
  const pois = bundle?.pois ?? [];

  // ---- places for the selectors ------------------------------------------------
  const myPlace = useMemo<Place | null>(() => (location ? {
    type: 'me', id: 'me', name: 'My location', subtitle: location.label ?? 'Current position', lat: location.lat, lng: location.lng,
  } : null), [location]);
  const fromPlace = from ?? myPlace;

  const places = useMemo<Place[]>(() => [
    ...(myPlace ? [myPlace] : []),
    ...(user?.home ? [{
      type: 'home' as const, id: 'home', name: user.home.label ?? 'Home', subtitle: 'Saved in your profile',
      lat: user.home.lat, lng: user.home.lng,
    }] : []),
    ...buildings.map((b): Place => ({ type: 'building', id: b.id, name: b.name, subtitle: b.code, lat: b.lat, lng: b.lng })),
    ...lots.map((l): Place => ({
      type: 'lot', id: l.id, name: l.name,
      subtitle: `${lotKindLabel[l.kind] ?? l.kind} · ${l.availability.status === 'closed' ? 'closed' : `${l.availability.free} free`}`,
      lat: l.lat, lng: l.lng,
    })),
    ...pois.map((p): Place => ({ type: 'poi', id: p.id, name: p.name, subtitle: POI_LABELS[p.category] ?? p.category, lat: p.lat, lng: p.lng })),
  ], [myPlace, user?.home, buildings, lots, pois]);
  const destinations = useMemo(() => places.filter((p) => p.type !== 'me'), [places]);
  const placeFor = (kind: 'lot' | 'building' | 'poi', id: string) => places.find((p) => p.type === kind && p.id === id) ?? null;

  const selectedLot = sheet?.kind === 'lot' ? lots.find((l) => l.id === sheet.id) ?? null : null;
  const selectedBuilding = sheet?.kind === 'building' ? buildings.find((b) => b.id === sheet.id) ?? null : null;
  const selectedPoi = sheet?.kind === 'poi' ? pois.find((p) => p.id === sheet.id) ?? null : null;

  // ---- camera helpers ------------------------------------------------------------
  const fit = (pts: [number, number][], minDelta = 0.006) => {
    if (pts.length === 0) return;
    setTracking(false);
    const lats = pts.map((p) => p[0]);
    const lngs = pts.map((p) => p[1]);
    mapRef.current?.animateToRegion({
      latitude: (Math.min(...lats) + Math.max(...lats)) / 2 - 0.0012,
      longitude: (Math.min(...lngs) + Math.max(...lngs)) / 2,
      latitudeDelta: Math.max(minDelta, (Math.max(...lats) - Math.min(...lats)) * 1.8),
      longitudeDelta: Math.max(minDelta, (Math.max(...lngs) - Math.min(...lngs)) * 1.5),
    });
  };

  // ---- opening sheets --------------------------------------------------------------
  const openLot = (lot: Lot) => {
    setTracking(false);
    setSheet({ kind: 'lot', id: lot.id });
    setPrediction(null);
    setForecast([]);
    setOutlook(null);
    setAlts(null);
    mapRef.current?.animateToRegion({ latitude: lot.lat - 0.0025, longitude: lot.lng, latitudeDelta: 0.009, longitudeDelta: 0.009 });
    const inThirty = meta ? new Date(new Date(meta.clock.now).getTime() + 30 * 60000) : null;
    api.prediction(lot.id, inThirty ? toLocalIso(inThirty) : undefined).then(setPrediction).catch(() => undefined);
    api.forecast(lot.id, 4).then(setForecast).catch(() => setForecast([]));
    api.outlook(lot.id).then(setOutlook).catch(() => setOutlook(null));
  };

  const openSheet = (kind: 'building' | 'poi', id: string, lat: number, lng: number) => {
    setTracking(false);
    setSheet({ kind, id });
    mapRef.current?.animateToRegion({ latitude: lat - 0.002, longitude: lng, latitudeDelta: 0.008, longitudeDelta: 0.008 });
  };

  const pressMarker = (id: string): void => {
    const [kind, key] = [id.slice(0, id.indexOf(':')), id.slice(id.indexOf(':') + 1)];
    if (kind === 'a' || kind === 'b') return pressMarker(key); // A/B bubbles sit on top of the chosen place
    if (kind === 'lot') {
      const lot = lots.find((l) => l.id === key);
      if (lot) openLot(lot);
    } else if (kind === 'building') {
      const b = buildings.find((x) => x.id === key);
      if (b) openSheet('building', b.id, b.lat, b.lng);
    } else if (kind === 'poi') {
      const p = pois.find((x) => x.id === key);
      if (p) openSheet('poi', p.id, p.lat, p.lng);
    }
  };

  // Opened from an alert: focus a specific lot
  useEffect(() => {
    if (!focusLotId) return;
    const lot = lots.find((l) => l.id === focusLotId);
    if (lot) openLot(lot);
    setFocusLotId(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusLotId, lots]);

  // ---- navigation ------------------------------------------------------------------
  const choose = (which: 'from' | 'to', p: Place) => {
    if (which === 'from') setFrom(p.type === 'me' ? null : p);
    else setTo(p);
    setPicker(null);
    setRoute(null);
    setCollapsed(false);
    const other = which === 'from' ? to : fromPlace;
    fit([[p.lat, p.lng], ...(other ? [[other.lat, other.lng] as [number, number]] : [])]);
  };

  const swap = () => {
    if (!to) return;
    const newFrom = to;
    const newTo = from && from.type !== 'me' ? from : null;
    setFrom(newFrom);
    setTo(newTo);
    setRoute(null);
  };

  const clear = () => {
    setFrom(null);
    setTo(null);
    setRoute(null);
    mapRef.current?.animateToRegion(CAMPUS_REGION);
  };

  /** FR-8 / FR-9 (and FR-6 by handing off to the Park tab when driving to a building). */
  const navigate = async (dest: Place, how: TravelMode, origin: Place | null = fromPlace) => {
    setTo(dest);
    setMode(how);
    if (!origin) {
      Alert.alert('Choose a starting point', 'Pick where you are starting from, or turn on location in Profile.');
      return;
    }
    const start = { lat: origin.lat, lng: origin.lng, label: origin.name };
    if (how === 'drive' && dest.type === 'building') {
      // Driving to a building means finding parking first: the Park tab ranks lots, then drives + walks
      setTrip(null);
      setTripOrigin(origin.type === 'me' ? null : start);
      setDestination({ buildingId: dest.id, room: dest.room, label: dest.name });
      setSheet(null);
      setTab('plan');
      return;
    }
    setRouting(true);
    try {
      let r: Route;
      if (dest.type === 'building') r = await api.directions(how, start, 'building', dest.id, accessible);
      else if (dest.type === 'lot') r = await api.directions(how, start, 'lot', dest.id, accessible);
      else r = await api.directions(how, start, 'point', undefined, accessible, { lat: dest.lat, lng: dest.lng, label: dest.name });
      setRoute({ mode: how, route: r, from: origin, to: dest });
      setSheet(null);
      setCollapsed(true);
      fit(r.polyline);
    } catch (e) {
      Alert.alert('No directions', (e as Error).message);
    } finally {
      setRouting(false);
    }
  };

  const go = () => (to ? navigate(to, mode) : setPicker('to'));

  /** FR-8 / FR-9: follow the route live with GPS. */
  const startNav = (simulate = false) => {
    if (!route) return;
    navi.start({
      route: route.route,
      lotId: route.mode === 'drive' && route.to.type === 'lot' ? route.to.id : undefined,
      simulate,
    });
    setRoute(null);
    setSheet(null);
  };

  /** Center on the blue dot and keep following it until the map is dragged. */
  const locateMe = () => {
    if (!location) {
      Alert.alert('Location', gpsMessage ?? 'Waiting for your position…');
      return;
    }
    if (locationSource !== 'device' && locationSource !== 'simulated') {
      Alert.alert('Simulated location', `You're using a demo location (${location.label ?? 'preset'}). Use your phone's GPS instead?`, [
        { text: 'Keep demo location', onPress: () => { setTracking(true); mapRef.current?.centerOn(location.lat, location.lng, 17); } },
        { text: 'Use phone GPS', onPress: () => setLocationSource('device').then(() => setTracking(true)).catch((e) => Alert.alert('Location', (e as Error).message)) },
      ]);
      return;
    }
    setTracking(true);
    mapRef.current?.centerOn(location.lat, location.lng, 17);
  };

  const parkedHere = async (lotId: string) => {
    const lot = lots.find((l) => l.id === lotId);
    if (!lot) return;
    try {
      await api.saveParking({ lat: lot.lat, lng: lot.lng, lot_id: lot.id });
      setRoute(null);
      Alert.alert('Parking saved', `Saved ${lot.name}. Find your way back from the My Car tab.`);
    } catch (e) {
      Alert.alert('Error', (e as Error).message);
    }
  };

  // ---- reports and alternatives (FR-13, FR-11) ----------------------------------------
  const report = async (kind: 'full' | 'leaving') => {
    if (!selectedLot) return;
    setReporting(true);
    try {
      const res = await api.report(selectedLot.id, kind, location, meta?.demo_mode ?? false);
      Alert.alert(res.accepted ? 'Thanks for reporting' : 'Report not accepted', res.effect ?? res.reason ?? '');
      refreshLots();
    } catch (e) {
      Alert.alert('Error', (e as Error).message);
    } finally {
      setReporting(false);
    }
  };

  const loadAlternatives = () => {
    if (!selectedLot) return;
    const buildingId = to?.type === 'building' ? to.id : undefined;
    api.alternatives(selectedLot.id, buildingId).then(setAlts).catch((e) => Alert.alert('Error', (e as Error).message));
  };

  // ---- what the map draws ------------------------------------------------------------
  const lotColor = (lot: Lot) => (lot.permit && !lot.permit.valid ? INVALID_GRAY : statusColor[lot.availability.status]);
  const visibleLots = useMemo(() => (validOnly ? lots.filter((l) => l.permit?.valid) : lots), [lots, validOnly]);
  const shownPois = useMemo(() => pois.filter((p) => poiFilter.includes(p.category)), [pois, poiFilter]);

  const polygons = useMemo<MapPolygon[]>(() => visibleLots.map((lot) => ({
    id: lot.id, coordinates: lot.polygon, color: lotColor(lot),
    fillOpacity: (sheet?.kind === 'lot' && sheet.id === lot.id) || (to?.type === 'lot' && to.id === lot.id) ? 0.65 : 0.38,
  })), [visibleLots, sheet, to]);

  const markers = useMemo<MapMarker[]>(() => {
    const out: MapMarker[] = [
      ...visibleLots.map((lot): MapMarker => ({
        id: `lot:${lot.id}`, kind: 'bubble', lat: lot.lat, lng: lot.lng, color: lotColor(lot), zIndex: 100,
        label: lot.availability.status === 'closed' ? '✕' : lot.permit && !lot.permit.valid ? 'P' : String(lot.availability.free),
      })),
      ...buildings.map((b): MapMarker => ({
        id: `building:${b.id}`, kind: 'pin', lat: b.lat, lng: b.lng, title: b.name, subtitle: b.code,
        color: favorites.buildings.includes(b.id) ? '#E5A100' : colors.green,
      })),
      ...shownPois.map((p): MapMarker => ({
        id: `poi:${p.id}`, kind: 'emoji', lat: p.lat, lng: p.lng, label: POI_ICONS[p.category], title: p.name,
      })),
    ];
    if (user?.home) out.push({ id: 'home:home', kind: 'emoji', lat: user.home.lat, lng: user.home.lng, label: '🏠', title: user.home.label ?? 'Home' });
    if (from && from.type !== 'me') out.push({ id: `a:${placeKey(from)}`, kind: 'bubble', lat: from.lat, lng: from.lng, label: 'A', color: START_COLOR, title: from.name, zIndex: 500 });
    if (to) out.push({ id: `b:${placeKey(to)}`, kind: 'bubble', lat: to.lat, lng: to.lng, label: 'B', color: DEST_COLOR, title: to.name, zIndex: 500 });
    if (route?.route.entrance) {
      const e = route.route.entrance;
      out.push({ id: 'entrance', kind: 'emoji', lat: e.lat, lng: e.lng, label: e.accessible ? '♿' : '🚪', title: e.name, zIndex: 600 });
    }
    if (navi.leg?.route.entrance) {
      const e = navi.leg.route.entrance;
      out.push({ id: 'nav-entrance', kind: 'emoji', lat: e.lat, lng: e.lng, label: e.accessible ? '♿' : '🚪', title: e.name, zIndex: 600 });
    }
    if (navi.leg) {
      out.push({ id: 'nav-dest', kind: 'bubble', lat: navi.leg.dest.lat, lng: navi.leg.dest.lng, label: '🏁', color: DEST_COLOR,
        title: navi.leg.dest.name, zIndex: 650 });
    }
    return out;
  }, [visibleLots, buildings, shownPois, favorites.buildings, user?.home, from, to, route, navi.leg]);

  // While navigating: the part already travelled in gray, the rest in color (updates with each GPS fix)
  const navSplit = useMemo(() => (navi.leg ? splitAt(navi.leg.prepared, navi.nav?.progress ?? null) : null),
    [navi.leg, navi.nav?.progress]);
  const polylines = useMemo<MapPolyline[]>(() => {
    if (navi.leg && navSplit) {
      const c = navi.leg.mode === 'drive' ? colors.info : colors.green;
      return [
        { id: 'nav-done', coordinates: navSplit.done, color: '#9AA5A0', width: 6 },
        { id: 'nav-ahead', coordinates: navSplit.ahead, color: c, width: 7, dashed: navi.leg.mode === 'walk' },
      ];
    }
    if (route) {
      return [{ id: 'route', coordinates: route.route.polyline, color: route.mode === 'drive' ? colors.info : colors.green, width: 5, dashed: route.mode === 'walk' }];
    }
    return [
      ...(trip?.drive ? [{ id: 'drive', coordinates: trip.drive.polyline, color: colors.info, width: 5 }] : []),
      ...(trip?.walk ? [{ id: 'walk', coordinates: trip.walk.polyline, color: colors.green, width: 4, dashed: true }] : []),
    ];
  }, [route, trip, navi.leg, navSplit]);

  // ---- FR-19 banner ------------------------------------------------------------------
  const activeEvents = events.filter((e) => e.active);
  const nextEvent = !activeEvents.length && meta
    ? events.find((e) => new Date(e.start).getTime() - new Date(meta.clock.now).getTime() < 12 * 3600_000)
    : undefined;
  const showEvents = () => {
    const list = (activeEvents.length ? activeEvents : nextEvent ? [nextEvent] : []).map((e) =>
      `${e.title}\n${e.effect === 'closed' ? 'Closed' : 'Reserved'}: ${(e.lot_names ?? e.lot_ids).join(', ')}\n${timeOf(e.start)} – ${timeOf(e.end)}`);
    Alert.alert('Parking restrictions', list.join('\n\n') || 'None right now');
  };

  const compact = collapsed || !!sheet;
  const routeLot = route?.to.type === 'lot' ? lots.find((l) => l.id === route.to.id) : undefined;

  return (
    <View style={{ flex: 1 }}>
      <CampusMap
        ref={mapRef}
        style={StyleSheet.absoluteFill}
        initialRegion={CAMPUS_REGION}
        polygons={polygons}
        markers={markers}
        polylines={polylines}
        onPressPolygon={(id) => pressMarker(`lot:${id}`)}
        onPressMarker={pressMarker}
        me={location ? { ...location, simulated: locationSource !== 'device' } : null}
        followZoom={navi.active ? (navi.follow ? (navi.leg?.mode === 'drive' ? 17 : 18) : null) : tracking ? 17 : null}
        onUserPan={() => { setTracking(false); if (navi.active) navi.setFollow(false); }}
      />

      {navi.active ? (
        <NavigationOverlay onRecenter={() => navi.setFollow(true)} />
      ) : (
        <>
        {/* Navigation selectors */}
        <View style={styles.top} pointerEvents="box-none">
          {compact ? (
            <Pressable style={styles.compactBar} onPress={() => { setCollapsed(false); setSheet(null); }} accessibilityRole="button"
              accessibilityLabel="Show directions panel">
              <Text style={{ fontSize: 16, marginRight: 8 }}>{to ? (mode === 'drive' ? '🚗' : '🚶') : '🔍'}</Text>
              <Text style={styles.compactText} numberOfLines={1}>
                {to ? `${fromPlace?.name ?? 'Start'}  →  ${to.name}` : 'Where to? Search buildings, rooms, lots'}
              </Text>
              <Text style={{ color: colors.muted, fontSize: 13 }}>▾</Text>
            </Pressable>
          ) : (
            <View style={styles.panel}>
              <View style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Selector letter="A" color={START_COLOR} label="From" value={fromPlace?.name} placeholder="Choose a starting point"
                    onPress={() => setPicker('from')} />
                  <View style={styles.divider} />
                  <Selector letter="B" color={DEST_COLOR} label="To" value={to ? `${to.name}${to.room ? ` · Room ${to.room}` : ''}` : undefined}
                    placeholder="Search a building, room or lot" onPress={() => setPicker('to')} />
                </View>
                <View style={{ alignItems: 'center' }}>
                  <IconButton icon="⇅" label="Swap start and destination" onPress={swap} style={{ marginLeft: 8, marginBottom: 6 }} />
                  <IconButton icon="▴" label="Hide directions panel" onPress={() => setCollapsed(true)} style={{ marginLeft: 8 }} />
                </View>
              </View>
              <Segmented options={MODES} value={mode} onChange={(m) => { setMode(m); setRoute(null); }} style={{ marginTop: 10 }} />
              <View style={[styles.row, { marginTop: 8 }]}>
                <Button
                  label={!to ? 'Choose a destination' : mode === 'drive' ? (to.type === 'building' ? 'Find parking & directions' : 'Driving directions') : 'Walking directions'}
                  onPress={go}
                  loading={routing}
                  style={{ flex: 1, marginVertical: 0 }}
                />
                {(from || to) && (
                  <Pressable onPress={clear} style={styles.clear} accessibilityRole="button" accessibilityLabel="Clear">
                    <Text style={{ color: colors.danger, fontWeight: '700' }}>Clear</Text>
                  </Pressable>
                )}
              </View>
            </View>
          )}
          <LocationChip source={locationSource} status={gpsStatus} label={location?.label ?? null} accuracy={location?.accuracy ?? null}
            onUseGps={() => setLocationSource('device').catch((e) => Alert.alert('Location', (e as Error).message))} />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 8 }} keyboardShouldPersistTaps="handled">
            <Chip floating label={validOnly ? '✓ My pass only' : 'My pass only'} active={validOnly} onPress={() => setValidOnly((v) => !v)} />
            {Object.keys(POI_LABELS).map((c) => (
              <Chip floating key={c} label={`${POI_ICONS[c]} ${POI_LABELS[c]}`} active={poiFilter.includes(c)}
                onPress={() => setPoiFilter((f) => (f.includes(c) ? f.filter((x) => x !== c) : [...f, c]))} />
            ))}
          </ScrollView>
        </View>

        {/* Bottom: a sheet, directions, or the legend */}
        <View style={styles.bottom} pointerEvents="box-none">
          {selectedLot ? (
            <LotSheet
              lot={selectedLot}
              favorite={favorites.lots.includes(selectedLot.id)}
              prediction={prediction?.lot_id === selectedLot.id ? prediction : null}
              forecast={forecast[0]?.lot_id === selectedLot.id ? forecast : []}
              outlook={outlook?.lot_id === selectedLot.id ? outlook : null}
              alts={alts}
              busy={reporting}
              canReport={!!user}
              onClose={() => setSheet(null)}
              onFavorite={() => toggleFavorite('lot', selectedLot.id).catch((e) => Alert.alert('Error', (e as Error).message))}
              onNavigate={(how) => { const p = placeFor('lot', selectedLot.id); if (p) navigate(p, how); }}
              onStartHere={() => { const p = placeFor('lot', selectedLot.id); if (p) choose('from', p); setSheet(null); }}
              onReport={report}
              onAlternatives={loadAlternatives}
              onPickAlternative={(id) => { const l = lots.find((x) => x.id === id); if (l) openLot(l); }}
            />
          ) : selectedBuilding ? (
            <BuildingSheet
              building={selectedBuilding}
              favorite={favorites.buildings.includes(selectedBuilding.id)}
              accessible={accessible}
              onClose={() => setSheet(null)}
              onFavorite={() => toggleFavorite('building', selectedBuilding.id).catch((e) => Alert.alert('Error', (e as Error).message))}
              onNavigate={(how) => { const p = placeFor('building', selectedBuilding.id); if (p) navigate(p, how); }}
              onStartHere={() => { const p = placeFor('building', selectedBuilding.id); if (p) choose('from', p); setSheet(null); }}
            />
          ) : selectedPoi ? (
            <PoiSheet
              poi={selectedPoi}
              icon={POI_ICONS[selectedPoi.category] ?? '📌'}
              label={POI_LABELS[selectedPoi.category] ?? selectedPoi.category}
              onClose={() => setSheet(null)}
              onNavigate={(how) => { const p = placeFor('poi', selectedPoi.id); if (p) navigate(p, how); }}
              onStartHere={() => { const p = placeFor('poi', selectedPoi.id); if (p) choose('from', p); setSheet(null); }}
            />
          ) : route ? (
            <RouteSheet
              mode={route.mode}
              route={route.route}
              from={route.from}
              to={route.to}
              lot={routeLot}
              onClose={() => { setRoute(null); setCollapsed(false); }}
              onStart={() => startNav(false)}
              onSimulate={meta?.demo_mode ? () => startNav(true) : undefined}
              onParkedHere={route.mode === 'drive' && routeLot ? () => parkedHere(routeLot.id) : undefined}
            />
          ) : (
            <>
              {(activeEvents.length > 0 || nextEvent) && (
                <Pressable style={styles.eventPill} onPress={showEvents} accessibilityRole="button">
                  <Text style={styles.eventText} numberOfLines={1}>
                    {activeEvents.length
                      ? `${activeEvents[0].type === 'game_day' ? '🏈' : '🚧'} ${activeEvents[0].title}: ${(activeEvents[0].lot_names ?? activeEvents[0].lot_ids).length} lot(s) ${activeEvents[0].effect} until ${timeOf(activeEvents[0].end)}${activeEvents.length > 1 ? ` (+${activeEvents.length - 1} more)` : ''}`
                      : `Later today: ${nextEvent!.title} at ${timeOf(nextEvent!.start)}`}
                  </Text>
                </Pressable>
              )}
              <View style={styles.legend}>
                {(['open', 'busy', 'nearly_full', 'full', 'closed'] as const).map((s) => (
                  <View key={s} style={styles.legendItem}>
                    <View style={[styles.dot, { backgroundColor: statusColor[s] }]} />
                    <Text style={styles.legendText}>{statusLabel[s]}</Text>
                  </View>
                ))}
                <View style={styles.legendItem}>
                  <View style={[styles.dot, { backgroundColor: INVALID_GRAY }]} />
                  <Text style={styles.legendText}>Not your pass</Text>
                </View>
              </View>
            </>
          )}
        </View>

        {/* Locate me (TR-19) */}
        {!sheet && !route && (
          <Pressable style={[styles.locate, tracking && { backgroundColor: colors.info }]} onPress={locateMe}
            accessibilityRole="button" accessibilityLabel="Show my location">
            <Text style={{ fontSize: 20, color: tracking ? '#fff' : colors.info }}>◎</Text>
          </Pressable>
        )}
        </>
      )}

      <PlacePicker
        visible={picker !== null}
        title={picker === 'from' ? 'Start from' : 'Where to?'}
        places={picker === 'from' ? places : destinations}
        selectedKey={picker === 'from' ? (fromPlace ? placeKey(fromPlace) : null) : to ? placeKey(to) : null}
        onSelect={(p) => picker && choose(picker, p)}
        onClose={() => setPicker(null)}
      />
    </View>
  );
}

/** TR-19 / TR-66: makes it obvious whether the blue dot is real GPS or a demo position. */
function LocationChip({ source, status, label, accuracy, onUseGps }: {
  source: string; status: string; label: string | null; accuracy: number | null; onUseGps: () => void;
}) {
  let text: string | null = null;
  let bg = 'rgba(27,31,28,0.78)';
  let action = false;
  if (source === 'device') {
    if (status === 'requesting') text = '📍 Asking for location permission…';
    else if (status === 'searching') text = '📍 Finding your location…';
    else if (status === 'active' && accuracy != null && accuracy > 60) { text = `📍 Weak GPS signal (±${Math.round(accuracy)} m)`; bg = colors.warning; }
  } else if (source === 'simulated') {
    text = '🧪 Simulated trip position'; bg = colors.demo;
  } else {
    text = `🧪 Demo location: ${label ?? source} · tap to use GPS`; bg = colors.demo; action = true;
  }
  if (status === 'denied' || status === 'services_off') { text = '📍 Location is off · tap to try GPS again'; bg = colors.warning; action = true; }
  if (!text) return null;
  return (
    <Pressable onPress={action ? onUseGps : undefined} style={[styles.locChip, { backgroundColor: bg }]} accessibilityRole={action ? 'button' : 'text'}>
      <Text style={styles.locChipText} numberOfLines={1}>{text}</Text>
    </Pressable>
  );
}

function Selector({ letter, color, label, value, placeholder, onPress }: {
  letter: string; color: string; label: string; value?: string; placeholder: string; onPress: () => void;
}) {
  return (
    <Pressable onPress={onPress} style={styles.selector} accessibilityRole="button" accessibilityLabel={`${label}: ${value ?? placeholder}`}>
      <View style={[styles.letter, { backgroundColor: color }]}>
        <Text style={styles.letterText}>{letter}</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text style={styles.selLabel}>{label}</Text>
        <Text style={[styles.selValue, !value && { color: colors.muted, fontWeight: '400' }]} numberOfLines={1}>
          {value ?? placeholder}
        </Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  top: { position: 'absolute', top: 10, left: 10, right: 10 },
  bottom: { position: 'absolute', left: 10, right: 10, bottom: 10 },
  panel: { backgroundColor: colors.card, borderRadius: radius.xl, padding: 12, ...shadow(2) },
  compactBar: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: colors.card, borderRadius: 24, height: 48,
    paddingHorizontal: 16, ...shadow(2),
  },
  compactText: { flex: 1, color: colors.text, fontSize: 15, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center' },
  selector: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6 },
  letter: { width: 24, height: 24, borderRadius: 12, alignItems: 'center', justifyContent: 'center', marginRight: 10 },
  letterText: { color: '#fff', fontWeight: '800', fontSize: 12 },
  selLabel: { fontSize: 11, color: colors.muted },
  selValue: { fontSize: 15, fontWeight: '600', color: colors.text },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: colors.border, marginLeft: 34 },
  clear: { paddingHorizontal: 12, height: 44, justifyContent: 'center' },
  eventPill: {
    alignSelf: 'center', backgroundColor: '#3E2723', borderRadius: 16, paddingHorizontal: 14, height: 32,
    justifyContent: 'center', marginBottom: 8, maxWidth: '100%', ...shadow(2),
  },
  eventText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  legend: {
    flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.94)',
    borderRadius: radius.lg, paddingHorizontal: 10, paddingVertical: 7, ...shadow(1),
  },
  legendItem: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 5, marginVertical: 2 },
  dot: { width: 10, height: 10, borderRadius: 5, marginRight: 4 },
  legendText: { fontSize: 11, color: colors.text },
  locate: {
    position: 'absolute', right: 14, top: '46%', width: 46, height: 46, borderRadius: 23, backgroundColor: colors.card,
    alignItems: 'center', justifyContent: 'center', ...shadow(2),
  },
  locChip: { alignSelf: 'flex-start', marginTop: 8, borderRadius: 14, paddingHorizontal: 12, height: 28, justifyContent: 'center', maxWidth: '100%' },
  locChipText: { color: '#fff', fontSize: 12, fontWeight: '700' },
});
