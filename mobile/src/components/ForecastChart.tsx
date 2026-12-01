import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import type { Prediction } from '../api/types';
import { colors, statusColor } from '../theme';

function barColor(fraction: number): string {
  if (fraction >= 0.97) return statusColor.full;
  if (fraction >= 0.85) return statusColor.nearly_full;
  if (fraction >= 0.6) return statusColor.busy;
  return statusColor.open;
}

function hourLabel(iso: string): string {
  const d = new Date(iso);
  const h = d.getHours();
  return `${h % 12 || 12}${h < 12 ? 'a' : 'p'}`;
}

/** FR-7: predicted occupancy for the next few hours, one bar per 30 minutes. */
export default function ForecastChart({ points }: { points: Prediction[] }) {
  if (points.length === 0) return null;
  const peak = points.reduce((a, b) => (b.predicted_fraction > a.predicted_fraction ? b : a));
  return (
    <View>
      <View style={styles.chart} accessibilityLabel={`Forecast: busiest around ${hourLabel(peak.at)}, about ${peak.predicted_free} spaces free`}>
        {points.map((p, i) => (
          <View key={p.at} style={styles.col}>
            <View style={styles.slot}>
              <View style={[styles.bar, {
                height: `${Math.max(6, Math.round(p.predicted_fraction * 100))}%`,
                backgroundColor: barColor(p.predicted_fraction),
                opacity: i === 0 ? 1 : 0.85,
              }]} />
            </View>
            <Text style={styles.label}>{i % 2 === 0 ? (i === 0 ? 'now' : hourLabel(p.at)) : ''}</Text>
          </View>
        ))}
      </View>
      <Text style={styles.caption}>
        Busiest around {hourLabel(peak.at)} (about {peak.predicted_free} free, {Math.round(peak.fill_probability * 100)}% chance full)
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  chart: { flexDirection: 'row', alignItems: 'flex-end', height: 74, marginTop: 6 },
  col: { flex: 1, alignItems: 'center' },
  slot: { height: 56, width: '100%', justifyContent: 'flex-end', alignItems: 'center' },
  bar: { width: '62%', borderRadius: 5, minHeight: 4 },
  label: { fontSize: 10, color: colors.muted, marginTop: 4, height: 13 },
  caption: { fontSize: 12, color: colors.muted, marginTop: 2 },
});
