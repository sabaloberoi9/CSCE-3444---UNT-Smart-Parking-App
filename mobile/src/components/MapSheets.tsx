import React from 'react';
import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from 'react-native';

import type { Building, Lot, Outlook, Place, Poi, Prediction, RecommendResult, Route, TravelMode } from '../api/types';
import { fmtDistance, maneuverIcon } from '../nav/geo';
import { colors, radius, shadow, statusColor, timeOf } from '../theme';
import ForecastChart from './ForecastChart';
import { Bar, Button, IconButton, Muted, StatusPill } from './ui';

/** Bottom sheets shown over the campus map: lot details, building details, a campus place, and directions. */

function SheetFrame({ children, onClose, title, right }: {
  children: React.ReactNode; onClose: () => void; title: string; right?: React.ReactNode;
}) {
  const { height } = useWindowDimensions();
  return (
    <View style={styles.sheet}>
      <View style={styles.handle} />
      <View style={styles.header}>
        <Text style={styles.title} numberOfLines={2}>{title}</Text>
        {right}
        <IconButton icon="✕" label="Close" onPress={onClose} style={{ marginLeft: 6 }} />
      </View>
      <ScrollView style={{ maxHeight: Math.round(height * 0.42) }} contentContainerStyle={{ paddingBottom: 4 }} showsVerticalScrollIndicator={false}>
        {children}
      </ScrollView>
    </View>
  );
}

function ActionRow({ children }: { children: React.ReactNode }) {
  return <View style={styles.actions}>{children}</View>;
}

/** FR-4, FR-5, FR-7, FR-11, FR-13, FR-16, FR-17, FR-28 */
export function LotSheet({
  lot, favorite, prediction, forecast, outlook, alts, busy, canReport, onClose, onFavorite, onNavigate, onStartHere, onReport,
  onAlternatives, onPickAlternative,
}: {
  lot: Lot;
  favorite: boolean;
  prediction: Prediction | null;
  forecast: Prediction[];
  outlook?: Outlook | null;
  alts: RecommendResult | null;
  busy: boolean;
  canReport: boolean;
  onClose: () => void;
  onFavorite: () => void;
  onNavigate: (mode: TravelMode) => void;
  onStartHere: () => void;
  onReport: (kind: 'full' | 'leaving') => void;
  onAlternatives: () => void;
  onPickAlternative: (lotId: string) => void;
}) {
  const a = lot.availability;
  const blocked = a.status === 'full' || a.status === 'closed';
  return (
    <SheetFrame
      title={lot.name}
      onClose={onClose}
      right={<IconButton icon={favorite ? '★' : '☆'} label={favorite ? 'Remove favorite' : 'Add to favorites'} active={favorite} onPress={onFavorite} />}
    >
      <View style={[styles.row, { marginTop: 2 }]}>
        <StatusPill status={a.status} free={a.free} />
        <Muted style={{ marginLeft: 8 }}>{a.trend} · updated {timeOf(a.updated_at)}</Muted>
      </View>
      <Bar fraction={a.fraction} color={statusColor[a.status]} />
      <Muted>
        {a.occupied}/{lot.capacity} spaces used{a.reported_full ? ' · reported full by students' : ''}
      </Muted>
      {lot.permit && (
        <Text style={[styles.permit, { color: lot.permit.valid ? colors.greenDark : colors.danger }]}>
          {lot.permit.valid ? '✓ ' : '✕ '}{lot.permit.reason}
        </Text>
      )}
      {a.closed_reason && <Text style={{ color: colors.danger, marginTop: 2 }}>{a.closed_reason}</Text>}
      {lot.admin_note && <Text style={styles.note}>📣 Parking Services: {lot.admin_note}</Text>}

      <ActionRow>
        <Button small label="🚗 Directions" onPress={() => onNavigate('drive')} style={{ flex: 1, marginRight: 6 }} />
        <Button small variant="secondary" label="🚶 Walk here" onPress={() => onNavigate('walk')} style={{ flex: 1, marginRight: 6 }} />
        <Button small variant="secondary" label="Start here" onPress={onStartHere} style={{ flex: 1 }} />
      </ActionRow>

      <Alternatives blocked={blocked} alts={alts} onAlternatives={onAlternatives} onPick={onPickAlternative} />

      <Text style={styles.h3}>Next 4 hours</Text>
      {outlook && (
        <Text style={[styles.outlook, outlook.full_now || outlook.fills_at ? { backgroundColor: '#FDECEA', color: colors.danger } : null]}>
          🔮 {outlook.summary}
        </Text>
      )}
      {prediction && (
        <Muted>In 30 min: about {prediction.predicted_free} free · {Math.round(prediction.fill_probability * 100)}% chance it's full</Muted>
      )}
      {forecast.length > 0 ? <ForecastChart points={forecast} /> : <Muted>Loading forecast…</Muted>}

      <Text style={styles.h3}>Hours & permits</Text>
      {lot.rules_summary.map((r) => <Muted key={r} style={{ marginBottom: 2 }}>• {r}</Muted>)}
      <Muted style={{ marginTop: 4 }}>
        ♿ {lot.accessible_spaces} accessible · ⚡ {lot.ev_chargers} EV
        {lot.pay_by_hour && lot.hourly_rate ? ` · $${lot.hourly_rate.toFixed(2)}/hr` : ''}
      </Muted>

      <Text style={styles.h3}>Tell other drivers</Text>
      <ActionRow>
        <Button small variant="secondary" label="Report full" onPress={() => onReport('full')} loading={busy} disabled={!canReport} style={{ flex: 1, marginRight: 6 }} />
        <Button small variant="secondary" label="I'm leaving" onPress={() => onReport('leaving')} loading={busy} disabled={!canReport} style={{ flex: 1 }} />
      </ActionRow>
    </SheetFrame>
  );
}

/** FR-11: when a lot is full or closed, offer the best nearby lots the user's pass allows. */
function Alternatives({ blocked, alts, onAlternatives, onPick }: {
  blocked: boolean; alts: RecommendResult | null; onAlternatives: () => void; onPick: (lotId: string) => void;
}) {
  if (!blocked && !alts) return null;
  return (
    <View style={styles.altBox}>
      {!alts ? (
        <Button small variant="danger" label="Find a nearby lot instead" onPress={onAlternatives} />
      ) : (
        <>
          <Text style={{ fontWeight: '700', color: colors.text, marginBottom: 4 }}>Try instead (near {alts.building.name}):</Text>
          {alts.recommendations.length === 0 && <Muted>No valid lots found for your pass.</Muted>}
          {alts.recommendations.map((r) => (
            <Pressable key={r.lot_id} onPress={() => onPick(r.lot_id)} style={styles.altRow}>
              <Text style={{ color: colors.text, fontWeight: '600', flex: 1 }}>{r.name}</Text>
              <Muted>~{r.predicted_free} free · {Math.round(r.chance_of_space * 100)}%</Muted>
            </Pressable>
          ))}
        </>
      )}
    </View>
  );
}

/** FR-3, FR-21, FR-23, FR-28 */
export function BuildingSheet({ building, favorite, accessible, onClose, onFavorite, onNavigate, onStartHere }: {
  building: Building;
  favorite: boolean;
  accessible: boolean;
  onClose: () => void;
  onFavorite: () => void;
  onNavigate: (mode: TravelMode) => void;
  onStartHere: () => void;
}) {
  return (
    <SheetFrame
      title={building.name}
      onClose={onClose}
      right={<IconButton icon={favorite ? '★' : '☆'} label={favorite ? 'Remove favorite' : 'Add to favorites'} active={favorite} onPress={onFavorite} />}
    >
      <Muted>{building.code}{building.aliases.length ? ` · also "${building.aliases[0]}"` : ''}</Muted>
      <ActionRow>
        <Button small label="🅿️ Find parking" onPress={() => onNavigate('drive')} style={{ flex: 1, marginRight: 6 }} />
        <Button small variant="secondary" label="🚶 Walk here" onPress={() => onNavigate('walk')} style={{ flex: 1, marginRight: 6 }} />
        <Button small variant="secondary" label="Start here" onPress={onStartHere} style={{ flex: 1 }} />
      </ActionRow>
      <Text style={styles.h3}>Entrances</Text>
      {building.entrances.map((e) => (
        <View key={e.name} style={styles.entrance}>
          <Text style={{ color: colors.text, flex: 1 }}>{e.name}</Text>
          {e.accessible ? <Text style={styles.accTag}>♿ Accessible</Text> : <Muted>Steps</Muted>}
        </View>
      ))}
      <Muted style={{ marginTop: 6 }}>
        {accessible
          ? 'Accessible routing is on: walking directions use the ♿ entrance.'
          : 'Walking directions take you to the closest entrance.'}
      </Muted>
    </SheetFrame>
  );
}

/** FR-22 */
export function PoiSheet({ poi, icon, label, onClose, onNavigate, onStartHere }: {
  poi: Poi; icon: string; label: string; onClose: () => void; onNavigate: (mode: TravelMode) => void; onStartHere: () => void;
}) {
  return (
    <SheetFrame title={`${icon} ${poi.name}`} onClose={onClose}>
      <Muted>{label}</Muted>
      <ActionRow>
        <Button small label="🚶 Walk here" onPress={() => onNavigate('walk')} style={{ flex: 1, marginRight: 6 }} />
        <Button small variant="secondary" label="🚗 Drive" onPress={() => onNavigate('drive')} style={{ flex: 1, marginRight: 6 }} />
        <Button small variant="secondary" label="Start here" onPress={onStartHere} style={{ flex: 1 }} />
      </ActionRow>
    </SheetFrame>
  );
}

/** FR-8 driving and FR-9 walking directions between any two places on the map. */
export function RouteSheet({ mode, route, from, to, lot, onClose, onStart, onSimulate, onParkedHere }: {
  mode: TravelMode;
  route: Route;
  from: Place;
  to: Place;
  lot?: Lot;
  onClose: () => void;
  /** start live turn-by-turn navigation with GPS */
  onStart?: () => void;
  /** demo mode: follow the route with a simulated position */
  onSimulate?: () => void;
  onParkedHere?: () => void;
}) {
  return (
    <SheetFrame title={`${mode === 'drive' ? '🚗 Drive' : '🚶 Walk'} to ${to.name}`} onClose={onClose}>
      <Text style={styles.big}>
        {route.duration_min < 1 ? '<1' : Math.round(route.duration_min)} min
        <Text style={styles.bigSub}>  ·  {fmtDistance(route.distance_m)}  ·  arrive {timeOf(route.eta)}</Text>
      </Text>
      <Muted>From {from.name}{route.entrance ? ` to the ${route.entrance.name}${route.entrance.accessible ? ' (♿)' : ''}` : ''}</Muted>
      {lot && (
        <View style={[styles.row, { marginTop: 6 }]}>
          <StatusPill status={lot.availability.status} free={lot.availability.free} />
          {lot.permit && (
            <Text style={[styles.permit, { marginTop: 0, marginLeft: 8, flex: 1, color: lot.permit.valid ? colors.greenDark : colors.danger }]} numberOfLines={2}>
              {lot.permit.valid ? '✓ ' : '✕ '}{lot.permit.reason}
            </Text>
          )}
        </View>
      )}
      {onStart && (
        <ActionRow>
          <Button label={`▶ Start ${mode === 'drive' ? 'driving' : 'walking'} navigation`} onPress={onStart} style={{ flex: 1, marginVertical: 0 }} />
        </ActionRow>
      )}
      <View style={{ marginTop: 8 }}>
        {(route.maneuvers?.length ? route.maneuvers : route.steps.map((t) => ({ type: 'turn', modifier: null, text: t, distance_m: 0 }))).map((m, i) => (
          <View key={i} style={styles.step}>
            <View style={styles.stepNum}><Text style={styles.stepNumText}>{route.maneuvers?.length ? maneuverIcon(m.type, m.modifier) : i + 1}</Text></View>
            <Text style={{ color: colors.text, flex: 1 }}>{m.text}</Text>
            {m.distance_m > 0 && <Muted>{fmtDistance(m.distance_m)}</Muted>}
          </View>
        ))}
      </View>
      <Muted style={{ marginTop: 4 }}>Route: {route.provider_label ?? route.provider}</Muted>
      <ActionRow>
        {onSimulate && <Button small variant="demo" label="Simulate trip" onPress={onSimulate} style={{ flex: 1, marginRight: 6 }} />}
        {onParkedHere && <Button small label="I parked here" onPress={onParkedHere} style={{ flex: 1, marginRight: 6 }} />}
        <Button small variant="secondary" label="Close" onPress={onClose} style={{ flex: 1 }} />
      </ActionRow>
    </SheetFrame>
  );
}

const styles = StyleSheet.create({
  sheet: {
    backgroundColor: colors.card, borderRadius: radius.xl, paddingHorizontal: 16, paddingTop: 8, paddingBottom: 12,
    ...shadow(3),
  },
  handle: { alignSelf: 'center', width: 40, height: 5, borderRadius: 2.5, backgroundColor: colors.track, marginBottom: 8 },
  header: { flexDirection: 'row', alignItems: 'center', marginBottom: 4 },
  title: { fontSize: 18, fontWeight: '800', color: colors.text, flex: 1, paddingRight: 6 },
  row: { flexDirection: 'row', alignItems: 'center' },
  permit: { marginTop: 6, fontWeight: '600' },
  note: { marginTop: 6, color: colors.text, backgroundColor: '#FFF8E1', borderRadius: 10, padding: 8, overflow: 'hidden' },
  actions: { flexDirection: 'row', marginTop: 8 },
  h3: { fontSize: 13, fontWeight: '700', color: colors.text, marginTop: 12, marginBottom: 2 },
  altBox: { marginTop: 8, backgroundColor: '#FDECEA', borderRadius: radius.md, padding: 10 },
  altRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 6 },
  entrance: {
    flexDirection: 'row', alignItems: 'center', paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border,
  },
  accTag: { color: colors.info, fontWeight: '700', fontSize: 12 },
  big: { fontSize: 26, fontWeight: '800', color: colors.text },
  outlook: {
    marginTop: 2, marginBottom: 4, padding: 8, borderRadius: 10, overflow: 'hidden', backgroundColor: colors.greenLight,
    color: colors.greenDark, fontWeight: '600',
  },
  bigSub: { fontSize: 14, fontWeight: '500', color: colors.muted },
  step: { flexDirection: 'row', alignItems: 'flex-start', marginBottom: 6 },
  stepNum: {
    width: 22, height: 22, borderRadius: 11, backgroundColor: colors.greenLight, alignItems: 'center',
    justifyContent: 'center', marginRight: 8, marginTop: 1,
  },
  stepNumText: { fontSize: 12, fontWeight: '700', color: colors.greenDark },
});
