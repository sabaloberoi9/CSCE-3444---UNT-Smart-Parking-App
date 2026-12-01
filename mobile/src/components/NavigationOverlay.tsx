import React, { useState } from 'react';
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { bannerText, fmtDistance, fmtMinutes, maneuverIcon } from '../nav/geo';
import { useApp } from '../state/AppContext';
import { useNav } from '../state/NavContext';
import { colors, radius, shadow, timeOf } from '../theme';
import { Button, Muted } from './ui';

/**
 * Turn-by-turn screen shown over the map while navigating (FR-8, FR-9): the next instruction with the
 * distance to it, time and distance left, arrival time, GPS quality, and what to do on arrival.
 */
export default function NavigationOverlay({ onRecenter }: { onRecenter: () => void }) {
  const { meta, location, locationSource, gpsStatus, lots } = useApp();
  const {
    leg, legNumber, legCount, phase, nav, then, follow, simulating, parkedSaved, stop, simulate, continueOnFoot,
    saveParkingHere, switchLot,
  } = useNav();
  const [showSteps, setShowSteps] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!leg) return null;

  const maneuvers = leg.route.maneuvers ?? [];
  const nextIdx = nav ? nav.next : Math.min(1, maneuvers.length - 1);
  const next = maneuvers[nextIdx];
  const after = maneuvers[nextIdx + 1];
  const dist = nav ? nav.distanceToNextM : (maneuvers[0]?.distance_m ?? 0);
  const banner = bannerText(next, dist);
  const remainingMin = nav ? nav.remainingMin : leg.route.duration_min;
  const remainingM = nav ? nav.remainingM : leg.route.distance_m;
  // arrival time on the app's clock (the demo clock in demo mode)
  const nowMs = meta ? new Date(meta.clock.now).getTime() : Date.now();
  const eta = timeOf(new Date(nowMs + remainingMin * 60_000).toISOString());
  const weakGps = locationSource === 'device' && (location?.accuracy ?? 0) > 50;
  const noGps = locationSource === 'device' && gpsStatus !== 'active';
  const icon = leg.mode === 'drive' ? '🚗' : leg.accessible ? '♿' : '🚶';
  // FR-11: the lot we're heading to filled up or closed while we drive
  const lotNow = leg.lotId ? lots.find((l) => l.id === leg.lotId) : undefined;
  const lotBlocked = phase !== 'arrived' && !!lotNow && (lotNow.availability.status === 'full' || lotNow.availability.status === 'closed');
  const color = phase === 'rerouting' ? colors.warning : phase === 'arrived' ? colors.info : leg.mode === 'drive' ? colors.greenDark : colors.green;

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); } catch (e) { Alert.alert('Navigation', (e as Error).message); } finally { setBusy(false); }
  };

  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <View style={styles.topCol} pointerEvents="box-none">
        {/* ---- next instruction ---- */}
        <View style={[styles.banner, { backgroundColor: color }]}>
          {phase === 'arrived' ? (
            <View style={styles.row}>
              <Text style={styles.icon}>🏁</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.dist}>You've arrived</Text>
                <Text style={styles.instr} numberOfLines={2}>{leg.dest.name}</Text>
              </View>
            </View>
          ) : phase === 'rerouting' ? (
            <View style={styles.row}>
              <Text style={styles.icon}>↻</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.dist}>Rerouting…</Text>
                <Text style={styles.instr}>Finding a new route from where you are</Text>
              </View>
            </View>
          ) : (
            <View style={styles.row}>
              <Text style={styles.icon}>{maneuverIcon(next?.type ?? 'depart', next?.modifier)}</Text>
              <View style={{ flex: 1 }}>
                <Text style={styles.dist}>{banner.distance}</Text>
                <Text style={styles.instr} numberOfLines={2}>{banner.text}</Text>
              </View>
            </View>
          )}
          {phase === 'navigating' && after && after.type !== 'arrive' && (after.along_m - (next?.along_m ?? 0)) < 150 && (
            <Text style={styles.then} numberOfLines={1}>Then {maneuverIcon(after.type, after.modifier)}  {after.text}</Text>
          )}
        </View>

        {/* ---- status chips ---- */}
        <View style={styles.chips} pointerEvents="none">
          {legCount > 1 && <Text style={styles.chip}>{icon} Step {legNumber} of {legCount}</Text>}
          {simulating || locationSource === 'simulated'
            ? <Text style={[styles.chip, { backgroundColor: colors.demo }]}>Simulated position</Text>
            : noGps
              ? <Text style={[styles.chip, { backgroundColor: colors.warning }]}>Waiting for GPS…</Text>
              : weakGps
                ? <Text style={[styles.chip, { backgroundColor: colors.warning }]}>Weak GPS ±{Math.round(location?.accuracy ?? 0)} m</Text>
                : location?.accuracy != null ? <Text style={styles.chip}>GPS ±{Math.round(location.accuracy)} m</Text> : null}
          {leg.route.provider === 'estimate' && <Text style={[styles.chip, { backgroundColor: '#5D4037' }]}>Estimated route</Text>}
        </View>

        {/* ---- FR-11: the lot filled up while you were on the way ---- */}
        {lotBlocked && (
          <View style={styles.alert}>
            <Text style={{ color: '#fff', fontWeight: '800', flex: 1 }}>
              {lotNow!.name} is now {lotNow!.availability.status === 'closed' ? 'closed' : 'full'}
            </Text>
            <Pressable style={styles.alertBtn} accessibilityRole="button" onPress={() => run(async () => {
              const name = await switchLot();
              if (!name) Alert.alert('No other lots', 'No other valid lot was found for your pass.');
            })}>
              <Text style={{ color: colors.danger, fontWeight: '800' }}>{busy ? '…' : 'Find another lot'}</Text>
            </Pressable>
          </View>
        )}
      </View>

      <View style={styles.bottomCol} pointerEvents="box-none">
        {!follow && (
          <Pressable style={styles.recenter} onPress={onRecenter} accessibilityRole="button" accessibilityLabel="Re-center on my position">
            <Text style={{ fontSize: 15, fontWeight: '800', color: colors.info }}>◎ Re-center</Text>
          </Pressable>
        )}

        {/* ---- bottom card ---- */}
        <View style={styles.bottom}>
          {phase === 'arrived' ? (
            leg.mode === 'drive' && leg.lotId ? (
              <>
                <Text style={styles.big}>Parked at {leg.dest.name}?</Text>
                <Muted>{parkedSaved ? 'Parking spot saved. Find it later on the My Car tab.' : 'Save where you parked so you can walk back to your car later.'}</Muted>
                {then ? (
                  <>
                    <Button label={parkedSaved ? `Walk to ${then.name}` : `Save spot & walk to ${then.name}`} loading={busy}
                      onPress={() => run(() => continueOnFoot(true))} />
                    {!parkedSaved && (
                      <Button small variant="secondary" label={`Walk to ${then.name} without saving`}
                        onPress={() => run(() => continueOnFoot(false))} />
                    )}
                  </>
                ) : (
                  !parkedSaved && <Button label="Save parking spot" loading={busy} onPress={() => run(saveParkingHere)} />
                )}
                <Button small variant="secondary" label="Done" onPress={stop} />
              </>
            ) : (
              <>
                <Text style={styles.big}>{leg.mode === 'walk' ? 'Walk complete' : 'Drive complete'}</Text>
                <Muted>
                  {leg.route.entrance
                    ? `You're at the ${leg.route.entrance.name}${leg.route.entrance.accessible ? ' (♿ accessible)' : ''}.`
                    : leg.dest.name}
                </Muted>
                <Button label="Done" onPress={stop} />
              </>
            )
          ) : (
            <>
              <View style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.big}>{fmtMinutes(remainingMin)}</Text>
                  <Muted>{fmtDistance(remainingM)} · arrive {eta} · {icon} to {leg.dest.name}</Muted>
                </View>
                <Pressable onPress={stop} style={styles.end} accessibilityRole="button" accessibilityLabel="End navigation">
                  <Text style={{ color: '#fff', fontWeight: '800' }}>End</Text>
                </Pressable>
              </View>
              <View style={[styles.row, { marginTop: 8 }]}>
                <Pressable onPress={() => setShowSteps((v) => !v)} style={styles.small} accessibilityRole="button">
                  <Text style={styles.smallText}>{showSteps ? '▾ Hide steps' : `▸ All steps (${maneuvers.length})`}</Text>
                </Pressable>
                {meta?.demo_mode && (
                  <Pressable onPress={() => simulate(!simulating)} style={[styles.small, { backgroundColor: '#F3E5F5' }]} accessibilityRole="button">
                    <Text style={[styles.smallText, { color: colors.demo }]}>{simulating ? '❚❚ Pause demo' : '▶ Simulate'}</Text>
                  </Pressable>
                )}
              </View>
              {showSteps && (
                <ScrollView style={{ maxHeight: 180, marginTop: 6 }}>
                  {maneuvers.map((m, i) => (
                    <View key={i} style={[styles.step, i === nextIdx && styles.stepNow, i < nextIdx && { opacity: 0.45 }]}>
                      <Text style={styles.stepIcon}>{maneuverIcon(m.type, m.modifier)}</Text>
                      <Text style={{ flex: 1, color: colors.text }}>{m.text}</Text>
                      {m.distance_m > 0 && <Muted>{fmtDistance(m.distance_m)}</Muted>}
                    </View>
                  ))}
                  <Muted style={{ marginTop: 4 }}>{leg.route.provider_label ?? leg.route.provider}</Muted>
                </ScrollView>
              )}
            </>
          )}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  topCol: { position: 'absolute', top: 10, left: 10, right: 10 },
  bottomCol: { position: 'absolute', left: 10, right: 10, bottom: 10 },
  banner: { borderRadius: radius.xl, padding: 14, ...shadow(3) },
  row: { flexDirection: 'row', alignItems: 'center' },
  icon: { fontSize: 34, color: '#fff', width: 48, textAlign: 'center', marginRight: 8 },
  dist: { color: '#fff', fontSize: 24, fontWeight: '800' },
  instr: { color: '#fff', fontSize: 16, fontWeight: '600', marginTop: 1 },
  then: { color: 'rgba(255,255,255,0.9)', fontSize: 13, marginTop: 8, fontWeight: '600' },
  chips: { marginTop: 8, flexDirection: 'row', flexWrap: 'wrap' },
  chip: {
    color: '#fff', backgroundColor: 'rgba(27,31,28,0.78)', fontSize: 12, fontWeight: '700', paddingHorizontal: 10,
    paddingVertical: 4, borderRadius: 11, overflow: 'hidden', marginRight: 6, marginBottom: 6,
  },
  alert: {
    backgroundColor: colors.danger, borderRadius: radius.lg, padding: 10, flexDirection: 'row', alignItems: 'center',
    ...shadow(2),
  },
  alertBtn: { backgroundColor: '#fff', borderRadius: 16, paddingHorizontal: 12, height: 32, justifyContent: 'center', marginLeft: 8 },
  recenter: {
    alignSelf: 'flex-end', backgroundColor: colors.card, borderRadius: 22, height: 44, paddingHorizontal: 16,
    justifyContent: 'center', marginBottom: 10, ...shadow(2),
  },
  bottom: { backgroundColor: colors.card, borderRadius: radius.xl, padding: 14, ...shadow(3) },
  big: { fontSize: 24, fontWeight: '800', color: colors.text },
  end: { backgroundColor: colors.danger, borderRadius: 22, height: 44, paddingHorizontal: 20, justifyContent: 'center' },
  small: { backgroundColor: colors.soft, borderRadius: 16, height: 32, paddingHorizontal: 12, justifyContent: 'center', marginRight: 8 },
  smallText: { fontSize: 13, fontWeight: '700', color: colors.text },
  step: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6, paddingHorizontal: 6, borderRadius: 10 },
  stepNow: { backgroundColor: colors.greenLight },
  stepIcon: { width: 28, fontSize: 16, textAlign: 'center', marginRight: 6 },
});
