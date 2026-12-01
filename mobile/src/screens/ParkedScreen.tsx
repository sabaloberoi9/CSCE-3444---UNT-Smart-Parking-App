import React, { useCallback, useEffect, useState } from 'react';
import { Alert, ScrollView, StyleSheet, Text, View } from 'react-native';

import { api } from '../api/client';
import type { Route, SavedParking } from '../api/types';
import CampusMap, { type MapMarker } from '../components/CampusMap';
import { Button, Card, Field, Muted, SectionLabel, Title } from '../components/ui';
import { useApp } from '../state/AppContext';
import { useNav } from '../state/NavContext';
import { fmtDistance } from '../nav/geo';
import { CAMPUS_REGION, colors, timeOf } from '../theme';

/** FR-27: save where you parked and walk back to your car. */
export default function ParkedScreen() {
  const { location, locationSource, user, setTab, meta } = useApp();
  const navi = useNav();
  const [saved, setSaved] = useState<SavedParking | null>(null);
  const [route, setRoute] = useState<Route | null>(null);
  const [level, setLevel] = useState('');
  const [row, setRow] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => api.savedParking().then(setSaved).catch(() => undefined), []);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    if (!location) return Alert.alert('No location', 'Waiting for GPS. You can also pick a demo location in Profile.');
    setBusy(true);
    try {
      setSaved(await api.saveParking({ lat: location.lat, lng: location.lng, level: level || undefined, row: row || undefined, note: note || undefined }));
      setRoute(null);
    } catch (e) {
      Alert.alert('Error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const walkBack = async () => {
    if (!location) return;
    setBusy(true);
    try {
      setRoute(await api.directions('walk', location, 'saved_parking', undefined, user?.accessible_routing));
    } catch (e) {
      Alert.alert('Error', (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const clear = async () => {
    await api.clearSavedParking();
    setSaved(null);
    setRoute(null);
  };

  const region = saved
    ? { latitude: saved.lat, longitude: saved.lng, latitudeDelta: 0.008, longitudeDelta: 0.008 }
    : CAMPUS_REGION;

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg }} contentContainerStyle={{ padding: 14 }} keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets>
      <Title>My car</Title>
      <CampusMap
        style={styles.mapWrap}
        region={region}
        markers={[
          ...(saved ? [{ id: 'car', kind: 'pin', lat: saved.lat, lng: saved.lng, title: 'Your car', color: colors.info } satisfies MapMarker] : []),
        ]}
        polylines={route ? [{ id: 'walk', coordinates: route.polyline, color: colors.green, width: 4 }] : []}
        me={location ? { ...location, simulated: locationSource !== 'device' } : null}
      />

      {saved ? (
        <Card>
          <Text style={styles.h2}>🚗 {saved.lot_name ?? 'Saved spot'}</Text>
          <Muted>
            Saved {timeOf(saved.saved_at)}
            {saved.level ? ` · Level ${saved.level}` : ''}{saved.row_label ? ` · Row ${saved.row_label}` : ''}
          </Muted>
          {saved.note && <Muted>{saved.note}</Muted>}
          <Button label={route ? 'Refresh route back to my car' : 'Walk back to my car'} onPress={walkBack} loading={busy}
            variant={route ? 'secondary' : 'primary'} />
          {route && (
            <>
              <Muted>{route.duration_min.toFixed(0)} min walk · {fmtDistance(route.distance_m)} · {route.provider_label ?? route.provider}</Muted>
              {route.steps.map((s, i) => <Text key={i} style={{ marginTop: 4, color: colors.text }}>{i + 1}. {s}</Text>)}
              <Button label="▶ Start walking navigation" onPress={() => { navi.start({ route }); setTab('map'); }} />
              {meta?.demo_mode && (
                <Button small variant="demo" label="Simulate the walk" onPress={() => { navi.start({ route, simulate: true }); setTab('map'); }} />
              )}
            </>
          )}
          <Button label="Clear saved spot" variant="secondary" onPress={clear} />
        </Card>
      ) : (
        <Card><Muted>No saved spot yet.</Muted></Card>
      )}

      <SectionLabel>Save my current spot</SectionLabel>
      <Card>
        <Muted>Using: {location?.label ?? 'current location'}</Muted>
        <View style={{ flexDirection: 'row', marginTop: 8 }}>
          <View style={{ flex: 1, marginRight: 8 }}><Field label="Level (garage)" value={level} onChangeText={setLevel} placeholder="3" /></View>
          <View style={{ flex: 1 }}><Field label="Row" value={row} onChangeText={setRow} placeholder="C" /></View>
        </View>
        <Field label="Note" value={note} onChangeText={setNote} placeholder="Near the stairwell" />
        <Button label="Save parking spot" onPress={save} loading={busy} />
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  h2: { fontSize: 17, fontWeight: '700', color: colors.text },
  mapWrap: { height: 220, borderRadius: 12, marginBottom: 12, borderWidth: 1, borderColor: colors.border },
});
