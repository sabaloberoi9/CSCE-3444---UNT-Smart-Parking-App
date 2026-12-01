import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, RefreshControl, Text, View } from 'react-native';

import { api } from '../api/client';
import type { AppNotification } from '../api/types';
import { Button, Card, Muted, Title } from '../components/ui';
import { useApp } from '../state/AppContext';
import { colors, timeOf } from '../theme';

const ICON: Record<string, string> = { lot_full: '🔴', lot_near_full: '🟠', leave_by: '⏰' };

/** FR-10 parking alerts, FR-11 alternative suggestions, FR-24 leave-by reminders. */
export default function AlertsScreen() {
  const { setUnread, setFocusLotId, setTab } = useApp();
  const [items, setItems] = useState<AppNotification[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.notifications();
      setItems(list);
      setUnread(list.filter((n) => !n.read).length);
    } finally {
      setLoading(false);
    }
  }, [setUnread]);

  useEffect(() => {
    load().catch(() => undefined);
  }, [load]);

  const open = async (n: AppNotification) => {
    if (!n.read) {
      await api.markRead([n.id]).catch(() => undefined);
      load().catch(() => undefined);
    }
    if (n.kind === 'leave_by') {
      setTab('schedule');
      return;
    }
    const lotId = n.data.alternative_lot_id ?? n.data.lot_id;
    if (lotId) {
      setFocusLotId(lotId);
      setTab('map');
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <FlatList
        contentContainerStyle={{ padding: 14 }}
        data={items}
        keyExtractor={(n) => String(n.id)}
        refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}
        ListHeaderComponent={
          <View>
            <Title>Alerts</Title>
            <Muted style={{ marginBottom: 10 }}>
              Alerts come from your favorite lots and your class schedule. Change them in Profile → Preferences & alerts.
            </Muted>
            {items.some((n) => !n.read) && (
              <Button small variant="secondary" label="Mark all read" onPress={() => api.markRead().then(load)} />
            )}
          </View>
        }
        ListEmptyComponent={<Card><Muted>No alerts yet. Star a lot on the map to get alerts when it fills up.</Muted></Card>}
        renderItem={({ item }) => (
          <Pressable onPress={() => open(item)}>
            <Card style={!item.read ? { borderColor: colors.green, borderWidth: 2 } : undefined}>
              <Text style={{ fontWeight: '700', color: colors.text }}>{ICON[item.kind] ?? '🔔'} {item.title}</Text>
              <Text style={{ color: colors.text, marginTop: 4 }}>{item.body}</Text>
              <Muted style={{ marginTop: 4 }}>{timeOf(item.created_at)}{item.data.alternative_lot_id ? ' · Tap to see the alternative' : ''}</Muted>
            </Card>
          </Pressable>
        )}
      />
    </View>
  );
}
