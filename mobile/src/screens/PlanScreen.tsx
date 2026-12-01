import React, { useEffect, useMemo, useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { api } from '../api/client';
import type { RecommendResult, Recommendation, SearchResult } from '../api/types';
import CampusMap, { type MapMarker } from '../components/CampusMap';
import { Bar, Button, Card, Chip, ErrorText, Muted, SectionLabel, Segmented, StatusPill, Title, ToggleRow } from '../components/ui';
import { useApp } from '../state/AppContext';
import { useNav } from '../state/NavContext';
import { colors, radius, statusColor, timeOf } from '../theme';

type SortKey = 'best' | 'walk' | 'chance';
const SORTS: { value: SortKey; label: string }[] = [
  { value: 'best', label: 'Best overall' },
  { value: 'walk', label: 'Shortest walk' },
  { value: 'chance', label: 'Surest space' },
];

/**
 * FR-3 select destination, FR-6 recommend, FR-7 prediction, FR-8 drive directions, FR-9 walking directions,
 * FR-11 alternatives when the lot fills, FR-26 park-and-walk comparison, TR-66 simulated trip.
 */
export default function PlanScreen() {
  const {
    user, location, locationSource, bundle, favorites, destination, setDestination, trip, setTrip, lots, setTab,
    tripOrigin, setTripOrigin, meta,
  } = useApp();
  const navi = useNav();
  const origin = tripOrigin ?? location;
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchResult[]>([]);
  const [accessible, setAccessible] = useState(user?.accessible_routing ?? false);
  const [rec, setRec] = useState<RecommendResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showExcluded, setShowExcluded] = useState(false);
  const [sort, setSort] = useState<SortKey>('best');
  const [phase, setPhase] = useState<'drive' | 'walk'>('drive');

  const building = useMemo(
    () => bundle?.buildings.find((b) => b.id === destination?.buildingId) ?? null,
    [bundle, destination],
  );

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) return setResults([]);
    let live = true;
    const t = setTimeout(() => api.search(q).then((r) => live && setResults(r.filter((x) => x.type === 'building'))).catch(() => undefined), 250);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);

  // New destination or starting point -> fetch recommendations automatically
  useEffect(() => {
    if (destination && !trip) findParking();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [destination?.buildingId, tripOrigin?.lat, tripOrigin?.lng, origin != null]);

  /** FR-26: compare lots by overall time, walking distance, or chance of finding a space. */
  const sorted = useMemo(() => {
    const list = [...(rec?.recommendations ?? [])];
    if (sort === 'walk') list.sort((a, b) => a.walk_minutes - b.walk_minutes);
    if (sort === 'chance') list.sort((a, b) => b.chance_of_space - a.chance_of_space);
    return list;
  }, [rec, sort]);

  // FR-11: watch the chosen lot; if it fills or closes, offer alternatives
  const chosenLive = trip ? lots.find((l) => l.id === trip.chosen.lot_id) : undefined;
  const chosenFull = !!chosenLive && (chosenLive.availability.status === 'full' || chosenLive.availability.status === 'closed');

  const findParking = async (exclude: string[] = [], acc = accessible) => {
    if (!destination || !origin) return;
    setLoading(true);
    setError(null);
    try {
      setRec(await api.recommend(destination.buildingId, origin, { accessible: acc, exclude }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const useNextClass = async () => {
    try {
      const nxt = await api.leaveBy(origin ?? undefined);
      if (!nxt) return Alert.alert('No upcoming classes', 'Add your classes on the Classes tab.');
      setTrip(null);
      setTripOrigin(null);
      setDestination({ buildingId: nxt.class.building_id, room: nxt.class.room, label: `${nxt.class.course} · ${nxt.class.building_name}` });
    } catch (e) {
      Alert.alert('Error', (e as Error).message);
    }
  };

  const choose = async (r: Recommendation) => {
    if (!origin || !destination || !rec) return;
    setLoading(true);
    try {
      const [drive, walk] = await Promise.all([
        api.directions('drive', origin, 'lot', r.lot_id),
        api.directions('walk', { lat: r.lat, lng: r.lng }, 'building', destination.buildingId, accessible),
      ]);
      setTrip({ result: rec, chosen: r, drive, walk });
      setPhase('drive');
    } catch (e) {
      Alert.alert('Error', (e as Error).message);
    } finally {
      setLoading(false);
    }
  };

  const switchToAlternative = async () => {
    if (!trip) return;
    const exclude = [trip.chosen.lot_id];
    setTrip(null);
    await findParking(exclude);
  };

  /**
   * FR-8 + FR-9 live: drive to the chosen lot with turn-by-turn directions, then "I parked" saves the spot
   * (FR-27) and walking directions to the building's entrance start (FR-21, FR-23). `simulate` follows the
   * route with a simulated position for demos (TR-66).
   */
  const startNavigation = (simulate: boolean) => {
    if (!trip?.drive || !destination) return;
    const b = bundle?.buildings.find((x) => x.id === destination.buildingId);
    navi.start({
      route: trip.drive,
      dest: { type: 'lot', id: trip.chosen.lot_id, lat: trip.chosen.lat, lng: trip.chosen.lng, name: trip.chosen.name },
      lotId: trip.chosen.lot_id,
      accessible,
      then: { buildingId: destination.buildingId, name: b?.code ?? destination.label ?? 'class' },
      simulate,
    });
    setTab('map');
  };

  const savePark = async () => {
    if (!trip) return;
    try {
      await api.saveParking({ lat: trip.chosen.lat, lng: trip.chosen.lng, lot_id: trip.chosen.lot_id });
      setPhase('walk');
      Alert.alert('Parking saved', 'Find your way back from the My Car tab.');
    } catch (e) {
      Alert.alert('Error', (e as Error).message);
    }
  };

  const endTrip = () => {
    if (navi.active) navi.stop();
    setTrip(null);
    setRec(null);
    setDestination(null);
    setTripOrigin(null);
  };

  // ------------------------------------------------------------------ trip view
  if (trip) {
    const route = phase === 'drive' ? trip.drive : trip.walk;
    const entrance = trip.walk?.entrance ?? trip.chosen.entrance; // FR-21: the door the walk ends at
    return (
      <View style={{ flex: 1, backgroundColor: colors.bg }}>
        <CampusMap
          style={{ height: 260 }}
          initialRegion={regionFor([...(trip.drive?.polyline ?? []), ...(trip.walk?.polyline ?? [])])}
          polylines={[
            ...(trip.drive ? [{ id: 'drive', coordinates: trip.drive.polyline, color: colors.info, width: 5 }] : []),
            ...(trip.walk ? [{ id: 'walk', coordinates: trip.walk.polyline, color: colors.green, width: 4, dashed: true }] : []),
          ]}
          markers={[
            { id: 'lot', kind: 'pin', lat: trip.chosen.lat, lng: trip.chosen.lng, title: trip.chosen.name, color: colors.info },
            ...(entrance ? [{
              id: 'entrance', kind: 'emoji', lat: entrance.lat, lng: entrance.lng, label: entrance.accessible ? '♿' : '🚪',
              title: entrance.name, zIndex: 600,
            } satisfies MapMarker] : []),
            ...(tripOrigin ? [{
              id: 'origin', kind: 'bubble', lat: tripOrigin.lat, lng: tripOrigin.lng, label: 'A', color: colors.green,
              title: tripOrigin.label ?? 'Start', zIndex: 500,
            } satisfies MapMarker] : []),
          ]}
          me={location ? { ...location, simulated: locationSource !== 'device' } : null}
        />
        <ScrollView contentContainerStyle={{ padding: 14 }}>
          {chosenFull && (
            <Card style={{ borderColor: colors.danger, backgroundColor: '#FDECEA' }}>
              <Text style={{ fontWeight: '700', color: colors.danger }}>
                {trip.chosen.name} is now {chosenLive?.availability.status === 'closed' ? 'closed' : 'full'}
              </Text>
              <Button label="Find another lot" variant="danger" onPress={switchToAlternative} />
            </Card>
          )}
          <Card>
            <Text style={styles.h2}>{trip.chosen.name} → {trip.result.building.name}</Text>
            <Muted>
              {trip.drive?.duration_min.toFixed(0)} min drive + {trip.walk?.duration_min.toFixed(0)} min walk ·
              {' '}{Math.round(trip.chosen.chance_of_space * 100)}% chance of a space
            </Muted>
            <Segmented
              options={[
                { value: 'drive', label: `🚗  Drive · ${trip.drive?.duration_min.toFixed(0) ?? '–'} min` },
                { value: 'walk', label: `${accessible ? '♿' : '🚶'}  Walk · ${trip.walk?.duration_min.toFixed(0) ?? '–'} min` },
              ]}
              value={phase}
              onChange={setPhase}
              style={{ marginTop: 10, marginBottom: 6 }}
            />
            {route && (
              <>
                <Muted>
                  {(route.distance_m / 1609.34).toFixed(2)} mi · {route.duration_min.toFixed(0)} min
                  {phase === 'walk' && route.entrance ? ` · to the ${route.entrance.name}` : ''}
                </Muted>
                {route.steps.map((s, i) => (
                  <View key={i} style={styles.stepRow}>
                    <View style={styles.stepNum}><Text style={styles.stepNumText}>{i + 1}</Text></View>
                    <Text style={styles.step}>{s}</Text>
                  </View>
                ))}
              </>
            )}
          </Card>
          <Button label={navi.active ? '▶ Back to navigation' : '▶ Start navigation'} onPress={() => (navi.active ? setTab('map') : startNavigation(false))} />
          {meta?.demo_mode && !navi.active && (
            <Button label="Simulate the drive and walk" variant="demo" onPress={() => startNavigation(true)} />
          )}
          <Button label="I parked here" variant="secondary" onPress={savePark} />
          <Button label="End trip" variant="secondary" onPress={endTrip} />
        </ScrollView>
      </View>
    );
  }

  // ------------------------------------------------------------------ planning view
  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg }} contentContainerStyle={{ padding: 14 }} keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets>
      <Title>Find parking</Title>

      <Card>
        <SectionLabel>Where are you going?</SectionLabel>
        {building ? (
          <View style={styles.between}>
            <View style={{ flex: 1 }}>
              <Text style={styles.h2}>{destination?.label ?? building.name}</Text>
              <Muted>{building.code}{destination?.room ? ` · Room ${destination.room}` : ''}</Muted>
            </View>
            <Button small variant="secondary" label="Change" onPress={() => { setDestination(null); setRec(null); }} />
          </View>
        ) : (
          <>
            <TextInput value={query} onChangeText={setQuery} placeholder="Building name, code or room"
              placeholderTextColor={colors.muted} style={styles.input} />
            {results.map((r) => (
              <Pressable key={r.id} style={styles.result} onPress={() => { setQuery(''); setResults([]); setDestination({ buildingId: r.id, room: r.room, label: r.name }); }}>
                <Text style={{ fontWeight: '600', color: colors.text }}>{r.name}</Text>
                <Muted>{r.code}{r.room ? ` · Room ${r.room}` : ''}</Muted>
              </Pressable>
            ))}
            <Button label="📅 My next class" variant="secondary" onPress={useNextClass} />
            {favorites.buildings.length > 0 && (
              <View style={[styles.row, { flexWrap: 'wrap', marginTop: 6 }]}>
                {favorites.buildings.map((id) => {
                  const b = bundle?.buildings.find((x) => x.id === id);
                  return b ? <Chip key={id} label={`★ ${b.code}`} onPress={() => setDestination({ buildingId: id, label: b.name })} /> : null;
                })}
              </View>
            )}
            <SectionLabel>All buildings</SectionLabel>
            <View style={[styles.row, { flexWrap: 'wrap' }]}>
              {(bundle?.buildings ?? []).map((b) => (
                <Chip key={b.id} label={b.code} onPress={() => setDestination({ buildingId: b.id, label: b.name })} />
              ))}
            </View>
          </>
        )}
        <ToggleRow
          label="♿ Accessible route and parking"
          hint="Only lots with accessible spaces, routed to accessible entrances"
          value={accessible}
          onChange={(v) => { setAccessible(v); if (destination) findParking([], v); }}
          last
        />
        <View style={[styles.between, { marginBottom: 4 }]}>
          <Muted style={{ flex: 1 }}>From: {origin?.label ?? 'Current location'} · Pass: {user?.permit_label}</Muted>
          {tripOrigin && (
            <Text style={{ color: colors.green, fontWeight: '600', fontSize: 13 }} onPress={() => setTripOrigin(null)}>Use my location</Text>
          )}
        </View>
        {building && <Button label="Find parking" onPress={() => findParking()} loading={loading} />}
        <ErrorText message={error} />
      </Card>

      {rec && (
        <>
          <SectionLabel>Recommended for your {rec.permit === 'none' ? 'visit' : 'pass'}</SectionLabel>
          {rec.recommendations.length > 1 && (
            <Segmented compact options={SORTS} value={sort} onChange={setSort} style={{ marginBottom: 10 }} />
          )}
          {rec.recommendations.length === 0 && (
            <Card><Text>No valid parking found for your pass right now.</Text></Card>
          )}
          {sorted.map((r) => (
            <Card key={r.lot_id} style={r.rank === 1 ? { borderColor: colors.green, borderWidth: 2 } : undefined}>
              <View style={styles.between}>
                <Text style={styles.h2}>{r.rank === 1 ? '⭐ ' : ''}{r.name}</Text>
                <StatusPill status={r.current.status} free={r.current.free} />
              </View>
              {r.permit.requires_payment && <Text style={styles.payTag}>Pay by hour · ${r.permit.hourly_rate?.toFixed(2)}/hr</Text>}
              <Muted style={{ marginTop: 4 }}>{r.explanation}</Muted>
              {/* FR-26 comparison */}
              <View style={[styles.row, { marginTop: 8 }]}>
                <Stat label="Drive" value={`${r.drive_minutes.toFixed(0)} min`} />
                <Stat label="Walk" value={`${r.walk_minutes.toFixed(0)} min`} />
                <Stat label="Total" value={`${r.total_minutes.toFixed(0)} min`} />
                <Stat label="Free at arrival" value={`~${r.predicted_free}`} />
              </View>
              <Text style={{ fontSize: 12, color: colors.muted, marginTop: 6 }}>
                Chance of a space at {timeOf(r.arrival_time)}
              </Text>
              <Bar fraction={r.chance_of_space} color={r.chance_of_space > 0.7 ? statusColor.open : r.chance_of_space > 0.4 ? statusColor.nearly_full : statusColor.full} />
              <Button label="Go here" small onPress={() => choose(r)} loading={loading} />
            </Card>
          ))}
          {rec.excluded.length > 0 && (
            <Pressable onPress={() => setShowExcluded((v) => !v)}>
              <SectionLabel>{showExcluded ? '▾' : '▸'} Why not other lots? ({rec.excluded.length})</SectionLabel>
            </Pressable>
          )}
          {showExcluded && (
            <Card>
              {rec.excluded.map((e) => (
                <Muted key={e.lot_id}>• {e.name}: {e.reason}</Muted>
              ))}
            </Card>
          )}
          <Muted style={{ textAlign: 'center', marginBottom: 20 }}>
            Predictions: {rec.prediction_method} · <Text onPress={() => setTab('map')} style={{ color: colors.green }}>View map</Text>
          </Muted>
        </>
      )}
    </ScrollView>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <View style={{ flex: 1 }}>
      <Text style={{ fontSize: 11, color: colors.muted }}>{label}</Text>
      <Text style={{ fontSize: 15, fontWeight: '700', color: colors.text }}>{value}</Text>
    </View>
  );
}

function regionFor(poly: [number, number][]) {
  if (!poly.length) return { latitude: 33.2105, longitude: -97.1505, latitudeDelta: 0.02, longitudeDelta: 0.02 };
  const lats = poly.map((p) => p[0]);
  const lngs = poly.map((p) => p[1]);
  const minLat = Math.min(...lats), maxLat = Math.max(...lats), minLng = Math.min(...lngs), maxLng = Math.max(...lngs);
  return {
    latitude: (minLat + maxLat) / 2,
    longitude: (minLng + maxLng) / 2,
    latitudeDelta: Math.max(0.006, (maxLat - minLat) * 1.4),
    longitudeDelta: Math.max(0.006, (maxLng - minLng) * 1.4),
  };
}

const styles = StyleSheet.create({
  h2: { fontSize: 16, fontWeight: '700', color: colors.text, flexShrink: 1 },
  row: { flexDirection: 'row', alignItems: 'center' },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  input: {
    borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 11,
    backgroundColor: colors.soft, color: colors.text, fontSize: 15, marginBottom: 6,
  },
  result: { paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border },
  step: { color: colors.text, flex: 1 },
  stepRow: { flexDirection: 'row', alignItems: 'flex-start', marginTop: 6 },
  stepNum: {
    width: 22, height: 22, borderRadius: 11, backgroundColor: colors.greenLight, alignItems: 'center',
    justifyContent: 'center', marginRight: 8,
  },
  stepNumText: { fontSize: 12, fontWeight: '700', color: colors.greenDark },
  payTag: {
    alignSelf: 'flex-start', marginTop: 6, backgroundColor: '#FFF4D6', color: '#8A5A00', fontSize: 12, fontWeight: '700',
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, overflow: 'hidden',
  },
});
