import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { useApp, type Tab } from '../state/AppContext';
import { colors, radius, shadow, timeOf } from '../theme';

/** TR-69: always visible while demo mode is on. Also shows offline state (FR-29). */
export function StatusBanner() {
  const { meta, offline, lastUpdated } = useApp();
  if (offline) {
    return (
      <View style={[styles.banner, { backgroundColor: colors.warning }]}>
        <Text style={styles.bannerText}>
          Offline · showing saved data{lastUpdated ? ` from ${timeOf(lastUpdated)}` : ''}
        </Text>
      </View>
    );
  }
  if (!meta?.demo_mode) return null;
  return (
    <View style={[styles.banner, { backgroundColor: colors.demo }]}>
      <Text style={styles.bannerText}>
        Simulated data · demo clock {timeOf(meta.clock.now)}
        {meta.clock.speed !== 1 ? ` (${meta.clock.speed}x)` : ''}
      </Text>
    </View>
  );
}

/** FR-10 fallback: alert banner for Expo Go on Android, where phone notifications aren't available. */
export function InAppAlertBanner() {
  const { inAppAlert, dismissInAppAlert, setFocusLotId, setTab } = useApp();
  React.useEffect(() => {
    if (!inAppAlert) return;
    const t = setTimeout(dismissInAppAlert, 8000);
    return () => clearTimeout(t);
  }, [inAppAlert, dismissInAppAlert]);
  if (!inAppAlert) return null;
  const lotId = inAppAlert.data.alternative_lot_id ?? inAppAlert.data.lot_id;
  return (
    <Pressable
      style={styles.alert}
      accessibilityRole="alert"
      onPress={() => {
        if (lotId) {
          setFocusLotId(lotId);
          setTab('map');
        } else {
          setTab('alerts');
        }
        dismissInAppAlert();
      }}
    >
      <View style={{ flex: 1 }}>
        <Text style={styles.alertTitle}>🔔 {inAppAlert.title}</Text>
        <Text style={styles.alertBody}>{inAppAlert.body}</Text>
      </View>
      <Pressable onPress={dismissInAppAlert} accessibilityLabel="Dismiss alert" hitSlop={10}>
        <Text style={styles.alertTitle}>✕</Text>
      </Pressable>
    </Pressable>
  );
}

const TABS: { key: Tab; label: string; icon: string }[] = [
  { key: 'map', label: 'Map', icon: '🗺️' },
  { key: 'plan', label: 'Park', icon: '🅿️' },
  { key: 'schedule', label: 'Classes', icon: '📅' },
  { key: 'parked', label: 'My Car', icon: '🚗' },
  { key: 'alerts', label: 'Alerts', icon: '🔔' },
  { key: 'profile', label: 'Profile', icon: '👤' },
];

export function TabBar() {
  const { tab, setTab, unread } = useApp();
  return (
    <View style={styles.tabBar}>
      {TABS.map((t) => {
        const active = t.key === tab;
        return (
          <Pressable
            key={t.key}
            onPress={() => setTab(t.key)}
            style={styles.tab}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={t.label}
          >
            <View style={[styles.iconPill, active && styles.iconPillActive]}>
              <Text style={styles.icon}>{t.icon}</Text>
            </View>
            <Text style={[styles.tabLabel, active && { color: colors.greenDark, fontWeight: '700' }]}>{t.label}</Text>
            {t.key === 'alerts' && unread > 0 && (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{unread > 9 ? '9+' : unread}</Text>
              </View>
            )}
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  banner: { paddingVertical: 5, alignItems: 'center' },
  alert: {
    position: 'absolute', top: 8, left: 10, right: 10, zIndex: 10, flexDirection: 'row',
    alignItems: 'flex-start', backgroundColor: colors.text, borderRadius: radius.lg, padding: 14, ...shadow(3),
  },
  alertTitle: { color: '#fff', fontWeight: '700', fontSize: 14 },
  alertBody: { color: '#fff', fontSize: 13, marginTop: 2 },
  bannerText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  tabBar: {
    flexDirection: 'row', borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border,
    backgroundColor: colors.card, paddingTop: 4, paddingBottom: 4,
  },
  tab: { flex: 1, alignItems: 'center', paddingVertical: 2 },
  iconPill: { width: 48, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  iconPillActive: { backgroundColor: colors.greenLight },
  icon: { fontSize: 17 },
  tabLabel: { fontSize: 11, color: colors.muted, marginTop: 2 },
  badge: {
    position: 'absolute', top: 0, right: 8, backgroundColor: colors.danger, borderRadius: 8, minWidth: 16, height: 16,
    paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: '#fff',
  },
  badgeText: { color: '#fff', fontSize: 10, fontWeight: '700' },
});
