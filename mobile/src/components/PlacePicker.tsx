import React, { useEffect, useMemo, useState } from 'react';
import { FlatList, Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';

import { api } from '../api/client';
import type { Place } from '../api/types';
import { colors, radius } from '../theme';

const TYPE_ICON: Record<Place['type'], string> = { me: '📍', home: '🏠', building: '🏛️', lot: '🅿️', poi: '📌' };

interface Props {
  visible: boolean;
  title: string;
  places: Place[];
  selectedKey?: string | null;
  onSelect: (place: Place) => void;
  onClose: () => void;
}

export const placeKey = (p: Place) => `${p.type}:${p.id}`;

/**
 * FR-3 / FR-20: navigation selector list. Pick a start or destination from your location, home, buildings,
 * parking lots and campus places. Typing runs the server's building search, so codes with room numbers
 * ("BLB 055"), nicknames ("super pit") and typos ("libary") all work; the local list filters as you type too.
 */
export default function PlacePicker({ visible, title, places, selectedKey, onSelect, onClose }: Props) {
  const [query, setQuery] = useState('');
  const [remote, setRemote] = useState<Place[]>([]);

  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setRemote([]);
      return;
    }
    let live = true; // ignore answers that arrive after the query changed
    const t = setTimeout(() => {
      api.search(q)
        .then((rs) => live && setRemote(rs.map((r): Place => ({
          type: r.type === 'building' ? 'building' : 'poi',
          id: r.id,
          name: r.name,
          subtitle: r.type === 'building' ? `${r.code ?? ''}${r.room ? ` · Room ${r.room}` : ''}` : (r.category ?? '').replace('_', ' '),
          lat: r.lat,
          lng: r.lng,
          room: r.room ?? null,
        }))))
        .catch(() => live && setRemote([])); // offline: the local filter below still works
    }, 220);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [query]);

  const list = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return places;
    const local = places.filter((p) => p.name.toLowerCase().includes(q) || p.subtitle.toLowerCase().includes(q));
    // Server matches first (they understand rooms and typos), then local matches not already listed
    const seen = new Set<string>();
    const out: Place[] = [];
    for (const p of [...remote, ...local]) {
      if (seen.has(placeKey(p))) continue;
      seen.add(placeKey(p));
      out.push(p);
    }
    return out;
  }, [places, remote, query]);

  const close = () => {
    setQuery('');
    onClose();
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={close}>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={close} accessibilityLabel="Close" />
        <View style={styles.sheet}>
          <View style={styles.handle} />
          <View style={styles.header}>
            <Text style={styles.title}>{title}</Text>
            <Pressable onPress={close} accessibilityLabel="Close" hitSlop={10} style={styles.close}>
              <Text style={{ fontSize: 15, color: colors.text }}>✕</Text>
            </Pressable>
          </View>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder="Search: building, code, room (BLB 055), lot"
            placeholderTextColor={colors.muted}
            style={styles.search}
            autoCorrect={false}
            autoCapitalize="none"
            accessibilityLabel="Search places"
          />
          <FlatList
            data={list}
            keyExtractor={placeKey}
            keyboardShouldPersistTaps="handled"
            ListEmptyComponent={<Text style={styles.empty}>No matches</Text>}
            renderItem={({ item }) => {
              const active = placeKey(item) === selectedKey;
              return (
                <Pressable
                  style={({ pressed }) => [styles.row, active && { backgroundColor: colors.greenLight }, pressed && { backgroundColor: colors.soft }]}
                  onPress={() => {
                    setQuery('');
                    onSelect(item);
                  }}
                  accessibilityState={{ selected: active }}
                >
                  <View style={styles.iconWrap}><Text style={styles.icon}>{TYPE_ICON[item.type]}</Text></View>
                  <View style={{ flex: 1 }}>
                    <Text style={styles.name} numberOfLines={1}>{item.name}</Text>
                    <Text style={styles.sub} numberOfLines={1}>{item.subtitle}</Text>
                  </View>
                  {active && <Text style={{ color: colors.green, fontWeight: '700' }}>✓</Text>}
                </Pressable>
              );
            }}
          />
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.35)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: colors.card, borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, paddingTop: 8,
    maxHeight: '82%', minHeight: '55%',
  },
  handle: { alignSelf: 'center', width: 40, height: 5, borderRadius: 2.5, backgroundColor: colors.track, marginBottom: 8 },
  header: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingHorizontal: 16 },
  title: { fontSize: 18, fontWeight: '800', color: colors.text },
  close: { width: 30, height: 30, borderRadius: 15, backgroundColor: colors.soft, alignItems: 'center', justifyContent: 'center' },
  search: {
    margin: 12, borderRadius: radius.md, paddingHorizontal: 14, paddingVertical: 11, fontSize: 15, color: colors.text,
    backgroundColor: colors.soft,
  },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 10 },
  iconWrap: { width: 36, height: 36, borderRadius: 18, backgroundColor: colors.soft, alignItems: 'center', justifyContent: 'center', marginRight: 12 },
  icon: { fontSize: 17 },
  name: { fontSize: 15, fontWeight: '600', color: colors.text },
  sub: { fontSize: 12, color: colors.muted, marginTop: 1 },
  empty: { textAlign: 'center', color: colors.muted, padding: 20 },
});
