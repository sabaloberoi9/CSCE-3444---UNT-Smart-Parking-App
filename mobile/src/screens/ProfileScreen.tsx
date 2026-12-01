import React, { useEffect, useState } from 'react';
import { Alert, Linking, ScrollView, StyleSheet, Text, View } from 'react-native';

import { api } from '../api/client';
import type { AuditRow, CampusEvent, LatLng, Lot, ModelInfo, ProfileChanges, ReportRow } from '../api/types';
import {
  Button, Card, Chip, ErrorText, Field, Muted, SectionLabel, Segmented, StatusPill, Title, ToggleRow,
} from '../components/ui';
import { PERMITS } from '../permits';
import { LOCATION_PRESETS, useApp } from '../state/AppContext';
import { colors, initials, timeOf, toLocalIso } from '../theme';

/** Simulated home locations for the demo (TR-66). */
const HOME_PRESETS: LatLng[] = [
  { lat: 33.185, lng: -97.115, label: 'Apartment (South Denton)' },
  { lat: 33.2046, lng: -97.1559, label: 'Mean Green Village' },
  { lat: 33.22, lng: -97.13, label: 'North Denton' },
  { lat: 33.17, lng: -97.09, label: 'Corinth' },
];

/**
 * Profile: account and password (FR-1), parking pass (FR-15), home, accessibility (FR-23) and alert
 * preferences (FR-10, FR-24), parking without a pass (FR-18), campus events (FR-19), demo controls (TR-66,
 * TR-67) and, for parking staff, administration (FR-14).
 */
export default function ProfileScreen() {
  const { user, meta, logout, updateProfile } = useApp();
  const [name, setName] = useState(user?.name ?? '');
  const [quietStart, setQuietStart] = useState(user?.notifications.quiet_start ?? '');
  const [quietEnd, setQuietEnd] = useState(user?.notifications.quiet_end ?? '');

  useEffect(() => {
    setName(user?.name ?? '');
    setQuietStart(user?.notifications.quiet_start ?? '');
    setQuietEnd(user?.notifications.quiet_end ?? '');
  }, [user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!user) return null;

  const save = async (changes: ProfileChanges, done?: string) => {
    try {
      await updateProfile(changes);
      if (done) Alert.alert('Saved', done);
    } catch (e) {
      Alert.alert('Could not save', (e as Error).message);
    }
  };

  /** For switches: same as save, but rejects on failure so the switch slides back. */
  const saveToggle = (changes: ProfileChanges) => updateProfile(changes).catch((e) => {
    Alert.alert('Could not save', (e as Error).message);
    throw e;
  });

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg }} contentContainerStyle={{ padding: 14 }} keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets>
      <Title>Profile</Title>

      <Card style={styles.header}>
        <View style={styles.avatar}><Text style={styles.avatarText}>{initials(user.name)}</Text></View>
        <View style={{ flex: 1 }}>
          <Text style={styles.name}>{user.name}</Text>
          <Muted>{user.email}</Muted>
          <View style={styles.tags}>
            <Text style={styles.tag}>{user.permit_label}</Text>
            <Text style={[styles.tag, user.role === 'admin' && { backgroundColor: '#E3F2FD', color: colors.info }]}>
              {user.role === 'admin' ? 'Parking admin' : user.role === 'visitor' ? 'Visitor' : 'Student'}
            </Text>
          </View>
        </View>
      </Card>

      <SectionLabel>Account</SectionLabel>
      <Card>
        <Field label="Name" value={name} onChangeText={setName} autoComplete="name" />
        <Button small variant="secondary" label="Save name" disabled={!name.trim() || name.trim() === user.name}
          onPress={() => save({ name: name.trim() }, 'Name updated.')} />
      </Card>

      <SectionLabel>Parking pass</SectionLabel>
      <Card>
        <View style={styles.wrap}>
          {PERMITS.map((p) => (
            <Chip key={p.key} label={p.label} active={user.permit === p.key} onPress={() => save({ permit: p.key })} />
          ))}
        </View>
        <Muted>The map grays out lots your pass can't use right now, and recommendations only include valid lots.</Muted>
      </Card>

      <SectionLabel>Home</SectionLabel>
      <HomeCard save={save} />

      <SectionLabel>Preferences & alerts</SectionLabel>
      <Card style={{ paddingVertical: 4 }}>
        <ToggleRow label="♿ Accessible routes and parking" hint="Accessible entrances, slower walking pace, lots with accessible spaces"
          value={user.accessible_routing} onChange={(v) => saveToggle({ accessible_routing: v })} />
        <ToggleRow label="Favorite lot nearly full" hint="Alert when a starred lot passes 90%"
          value={user.notifications.near_full} onChange={(v) => saveToggle({ notifications: { near_full: v } })} />
        <ToggleRow label="Favorite lot full" hint="Includes the best alternative lot"
          value={user.notifications.full} onChange={(v) => saveToggle({ notifications: { full: v } })} />
        <ToggleRow label="Leave-by reminders" hint="15 minutes before you need to leave for class"
          value={user.notifications.leave_by} onChange={(v) => saveToggle({ notifications: { leave_by: v } })} last />
      </Card>
      <Card>
        <Text style={styles.cardTitle}>Quiet hours</Text>
        <Muted style={{ marginBottom: 8 }}>No alerts between these times (24-hour, e.g. 22:00 to 07:00).</Muted>
        <View style={{ flexDirection: 'row' }}>
          <View style={{ flex: 1, marginRight: 8 }}>
            <Field label="Start" value={quietStart} onChangeText={setQuietStart} placeholder="22:00" keyboardType="numbers-and-punctuation" />
          </View>
          <View style={{ flex: 1 }}>
            <Field label="End" value={quietEnd} onChangeText={setQuietEnd} placeholder="07:00" keyboardType="numbers-and-punctuation" />
          </View>
        </View>
        <Button small variant="secondary" label="Save quiet hours"
          onPress={() => save({ notifications: { quiet_start: quietStart || null, quiet_end: quietEnd || null } }, 'Quiet hours updated.')} />
      </Card>

      <LocationSection />
      <PredictionModelSection />
      <NoPassSection />
      <EventsSection />

      <SectionLabel>Password</SectionLabel>
      <PasswordCard />

      {/* TR-67: demo controls are for the demo accounts and admins; the server refuses everyone else */}
      {meta?.demo_mode && user.demo_controls !== false && <DemoPanel />}
      {user.role === 'admin' && <AdminPanel />}

      <Card>
        <Button label="Log out" variant="secondary" onPress={logout} />
        {meta?.version && <Muted style={{ textAlign: 'center', marginTop: 4 }}>UNT Smart Parking & Navigation v{meta.version}</Muted>}
      </Card>
      <View style={{ height: 24 }} />
    </ScrollView>
  );
}

function HomeCard({ save }: { save: (c: ProfileChanges, done?: string) => Promise<void> }) {
  const { user, location } = useApp();
  if (!user) return null;
  return (
    <Card>
      <Text style={styles.cardTitle}>{user.home?.label ?? 'Not set'}</Text>
      <View style={[styles.wrap, { marginTop: 6 }]}>
        {HOME_PRESETS.map((h) => (
          <Chip key={h.label} label={h.label ?? ''} active={user.home?.label === h.label} onPress={() => save({ home: h })} />
        ))}
      </View>
      <Button small variant="secondary" label="Use my current location"
        onPress={() => location && save({ home: { lat: location.lat, lng: location.lng, label: 'Home (saved spot)' } }, 'Home updated.')} />
      <Muted style={{ marginTop: 4 }}>Home shows on the map, can be picked as a starting point, and is used for leave-by times.</Muted>
    </Card>
  );
}

/** TR-19 phone GPS (default) or TR-66 simulated location for demos. */
function LocationSection() {
  const { locationSource, setLocationSource, location, gpsStatus, gpsMessage, compassHeading } = useApp();
  const pick = (source: string) => setLocationSource(source).catch((e) => Alert.alert('Location', (e as Error).message));
  const statusText: Record<string, string> = {
    off: 'GPS off', requesting: 'Asking for permission…', searching: 'Finding your position…', active: 'GPS active',
    denied: 'Permission denied', services_off: 'Location Services off', error: 'GPS error',
  };
  const age = location?.at ? Math.max(0, Math.round((Date.now() - location.at) / 1000)) : null;
  return (
    <>
      <SectionLabel>My location</SectionLabel>
      <Card>
        <View style={styles.wrap}>
          <Chip label="📍 Phone GPS" active={locationSource === 'device'} onPress={() => pick('device')} />
          {Object.entries(LOCATION_PRESETS).map(([key, p]) => (
            <Chip key={key} label={`🧪 ${p.label ?? key}`} active={locationSource === key} onPress={() => pick(key)} />
          ))}
        </View>
        {locationSource === 'device' ? (
          <>
            <Text style={[styles.cardTitle, { marginTop: 4, color: gpsStatus === 'active' ? colors.greenDark : colors.warning }]}>
              {statusText[gpsStatus] ?? gpsStatus}
            </Text>
            {location && gpsStatus === 'active' && (
              <Muted>
                {location.lat.toFixed(5)}, {location.lng.toFixed(5)}
                {location.accuracy != null ? ` · ±${Math.round(location.accuracy)} m` : ''}
                {age != null ? ` · ${age < 5 ? 'just now' : `${age}s ago`}` : ''}
                {location.speed != null && location.speed > 0.5 ? ` · ${(location.speed * 2.237).toFixed(0)} mph` : ''}
                {compassHeading != null ? ` · facing ${Math.round(compassHeading)}°` : ''}
              </Muted>
            )}
          </>
        ) : (
          <Muted>
            {locationSource === 'simulated' ? 'Simulated trip position' : `Demo location: ${location?.label ?? locationSource}`}
            {location ? ` (${location.lat.toFixed(4)}, ${location.lng.toFixed(4)})` : ''}
          </Muted>
        )}
        {gpsMessage && <Text style={{ color: colors.warning, marginTop: 4 }}>{gpsMessage}</Text>}
        {(gpsStatus === 'denied' || gpsStatus === 'services_off') && (
          <Button small variant="secondary" label="Open Settings" onPress={() => Linking.openSettings()} />
        )}
        <Muted style={{ marginTop: 4 }}>
          Phone GPS is used for the blue dot, recommendations and turn-by-turn directions. Demo locations (🧪) let
          you show the app away from campus; navigation's Simulate button moves a demo position along the route.
        </Muted>
      </Card>
    </>
  );
}

/** FR-7, TR-70: which prediction model is running and how accurate it was on held-out weeks. */
function PredictionModelSection() {
  const [info, setInfo] = useState<ModelInfo | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { api.model().then(setInfo).catch(() => undefined); }, []);
  if (!info) return null;
  const h = info.metrics?.headline;
  return (
    <>
      <SectionLabel>Parking predictions</SectionLabel>
      <Card>
        <Text style={styles.cardTitle}>{info.label}</Text>
        <Muted>
          {info.status === 'ready' ? 'Trained model in use' : info.status === 'training' ? 'Training now… (using a fallback meanwhile)' : 'Using a fallback (model not trained)'}
          {info.trained_at ? ` · trained ${info.trained_at.slice(0, 10)}` : ''}
        </Muted>
        {h && (
          <Muted style={{ marginTop: 4 }}>
            Tested on weeks {info.metrics?.test_weeks ?? '13-16'}: off by about {h.mae_spaces_30_min} spaces 30 min ahead and {h.mae_spaces_60_min} spaces
            1 hour ahead, vs {h.baseline_historical_average_30_min} for a historical average ({h.improvement_vs_historical_average_30_min} better).
            Simulated data.
          </Muted>
        )}
        <Button small variant="secondary" label={open ? 'Hide how it works' : 'How it works'} onPress={() => setOpen((v) => !v)} />
        {open && info.how_it_works.map((t) => <Muted key={t} style={{ marginTop: 4 }}>• {t}</Muted>)}
      </Card>
    </>
  );
}

/** FR-18 */
function NoPassSection() {
  const [lots, setLots] = useState<Lot[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <>
      <SectionLabel>Parking without a pass</SectionLabel>
      <Card>
        {lots === null ? (
          <Button small variant="secondary" label="Show visitor and pay-by-hour options"
            onPress={() => api.noPassOptions().then(setLots).catch((e) => setError((e as Error).message))} />
        ) : lots.length === 0 ? (
          <Muted>No public parking available right now.</Muted>
        ) : (
          lots.map((l) => (
            <View key={l.id} style={[styles.between, { marginBottom: 8 }]}>
              <View style={{ flex: 1, paddingRight: 8 }}>
                <Text style={{ fontWeight: '600', color: colors.text }}>{l.name}</Text>
                <Muted>{l.permit?.reason}</Muted>
              </View>
              <StatusPill status={l.availability.status} free={l.availability.free} />
            </View>
          ))
        )}
        <ErrorText message={error} />
      </Card>
    </>
  );
}

/** FR-19: everyone can see upcoming closures and game-day restrictions. */
function EventsSection() {
  const { events } = useApp();
  return (
    <>
      <SectionLabel>Campus events & closures</SectionLabel>
      <Card>
        {events.length === 0 && <Muted>No closures or event parking in the next two weeks.</Muted>}
        {events.map((e) => (
          <View key={e.id} style={styles.eventRow}>
            <Text style={{ fontSize: 18, marginRight: 10 }}>{e.type === 'game_day' ? '🏈' : e.effect === 'closed' ? '🚧' : '🎟️'}</Text>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.text, fontWeight: '600' }}>
                {e.title}{e.active ? '  ' : ''}{e.active && <Text style={styles.now}> NOW </Text>}
              </Text>
              <Muted>
                {new Date(e.start).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} {timeOf(e.start)}–{timeOf(e.end)}
                {' · '}{e.effect === 'closed' ? 'Closed' : 'Reserved'}: {(e.lot_names ?? e.lot_ids).join(', ')}
              </Muted>
            </View>
          </View>
        ))}
      </Card>
    </>
  );
}

function PasswordCard() {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    setError(null);
    if (next.length < 8) return setError('New password must be at least 8 characters');
    if (next !== confirm) return setError("New passwords don't match");
    setBusy(true);
    try {
      await api.changePassword(current, next);
      setCurrent('');
      setNext('');
      setConfirm('');
      Alert.alert('Password changed', 'Use your new password next time you log in.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <Field label="Current password" value={current} onChangeText={setCurrent} secureTextEntry />
      <Field label="New password (8+ characters)" value={next} onChangeText={setNext} secureTextEntry />
      <Field label="Confirm new password" value={confirm} onChangeText={setConfirm} secureTextEntry />
      <ErrorText message={error} />
      <Button small label="Change password" onPress={submit} loading={busy} disabled={!current || !next} />
    </Card>
  );
}

/** TR-67 demo control panel. */
function DemoPanel() {
  const { meta, refreshLots, refreshMeta, lots } = useApp();
  const [lotId, setLotId] = useState('welch_lot');
  const [time, setTime] = useState('');
  const [log, setLog] = useState<string[]>([]);
  const note = (s: string) => setLog((l) => [s, ...l].slice(0, 6));

  const run = async (label: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
      note(`✓ ${label}`);
    } catch (e) {
      note(`✕ ${label}: ${(e as Error).message}`);
    }
    await Promise.all([refreshLots(), refreshMeta()]);
  };

  const jumpTo = (hhmm: string) => {
    const base = meta ? new Date(meta.clock.now) : new Date();
    const [h, m] = hhmm.split(':').map(Number);
    base.setHours(h, m, 0, 0);
    return toLocalIso(base);
  };

  const speed = meta?.clock.speed === 30 ? '30' : meta?.clock.speed === 0 ? '0' : '1';

  return (
    <>
      <SectionLabel>Demo control panel</SectionLabel>
      <Card style={{ borderColor: colors.demo, borderWidth: 1.5 }}>
        <Text style={{ fontWeight: '700', color: colors.demo }}>
          Demo clock: {meta ? `${new Date(meta.clock.now).toDateString()} ${timeOf(meta.clock.now)}` : '—'}
        </Text>
        <Text style={[styles.label, { marginTop: 10 }]}>Clock speed</Text>
        <Segmented
          compact
          options={[{ value: '0', label: 'Paused' }, { value: '1', label: '1×' }, { value: '30', label: '30×' }]}
          value={speed}
          onChange={(v) => run(`Speed ${v}x`, () => api.demoClock({ speed: Number(v) }))}
        />
        <Text style={[styles.label, { marginTop: 10 }]}>Jump to</Text>
        <View style={styles.wrap}>
          {['08:30', '09:50', '11:15', '17:30', '19:30'].map((t) => (
            <Chip key={t} label={timeOf(jumpTo(t))} onPress={() => run(`Clock ${t}`, () => api.demoClock({ time: jumpTo(t) }))} />
          ))}
          <Chip label="+15 min" onPress={() => run('+15 minutes', () => api.demoClock({ advance_minutes: 15 }))} />
        </View>
        <Field label="Exact time (YYYY-MM-DDTHH:MM)" value={time} onChangeText={setTime} placeholder="2026-09-21T09:50" autoCapitalize="none" />
        <Button small variant="demo" label="Set clock" disabled={!time} onPress={() => run(`Clock ${time}`, () => api.demoClock({ time }))} />

        <Text style={[styles.label, { marginTop: 10 }]}>Lot</Text>
        <View style={styles.wrap}>
          {lots.map((l) => <Chip key={l.id} label={l.name.replace(/ (Lot|Garage)$/, '')} active={lotId === l.id} onPress={() => setLotId(l.id)} />)}
        </View>
        <View style={{ flexDirection: 'row' }}>
          <Button small variant="demo" label="Fill lot" style={{ flex: 1, marginRight: 4 }} onPress={() => run('Fill lot', () => api.demoLot(lotId, 'full'))} />
          <Button small variant="demo" label="Empty lot" style={{ flex: 1, marginRight: 4 }} onPress={() => run('Empty lot', () => api.demoLot(lotId, 'empty'))} />
          <Button small variant="secondary" label="Normal" style={{ flex: 1 }} onPress={() => run('Normal', () => api.demoLot(lotId, 'normal'))} />
        </View>
        <Button small variant="demo" label="Send simulated 'full' reports (with spam)" onPress={() => run('Simulated reports', async () => {
          const r = await api.demoReports(lotId);
          r.forEach((x) => note(`${x.user}: ${x.accepted ? 'accepted' : `rejected (${x.reason})`}`));
        })} />
        <Button small variant="demo" label="Start game day (reserves event lots)" onPress={() => run('Game day started', () => api.demoGameDay())} />
        <Button small variant="danger" label="Reset all demo data" onPress={() => run('Reset', () => api.demoReset())} />
        {log.map((l, i) => <Muted key={i}>{l}</Muted>)}
      </Card>
    </>
  );
}

/** FR-14 parking administration: capacities, notes, closures and event reservations, report review, audit log. */
function AdminPanel() {
  const { lots, refreshLots, meta } = useApp();
  const [view, setView] = useState<'lots' | 'reports' | 'audit'>('lots');
  const [lotId, setLotId] = useState('');
  const [capacity, setCapacity] = useState('');
  const [note, setNote] = useState('');
  const [title, setTitle] = useState('');
  const [hours, setHours] = useState('4');
  const [events, setEvents] = useState<CampusEvent[]>([]);
  const [reports, setReports] = useState<ReportRow[]>([]);
  const [audit, setAudit] = useState<AuditRow[]>([]);

  const loadEvents = () => api.events().then(setEvents).catch(() => undefined);
  useEffect(() => { loadEvents(); }, []);
  useEffect(() => {
    if (view === 'reports') api.adminReports().then(setReports).catch(() => undefined);
    if (view === 'audit') api.adminAuditLog().then(setAudit).catch(() => undefined);
  }, [view]);

  const lot = lots.find((l) => l.id === lotId);

  const saveLot = async () => {
    try {
      await api.adminUpdateLot(lotId, capacity ? parseInt(capacity, 10) : undefined, note);
      Alert.alert('Saved', 'Lot updated. The change is recorded in the audit log.');
      refreshLots();
    } catch (e) {
      Alert.alert('Error', (e as Error).message);
    }
  };

  const createEvent = async (effect: 'closed' | 'reserved') => {
    const start = meta ? new Date(meta.clock.now) : new Date();
    const end = new Date(start.getTime() + (parseFloat(hours) || 1) * 3600_000);
    try {
      await api.adminCreateEvent({
        title: title || (effect === 'closed' ? 'Maintenance' : 'Event parking'), effect, lot_ids: [lotId],
        start: toLocalIso(start), end: toLocalIso(end),
      });
      setTitle('');
      loadEvents();
      refreshLots();
    } catch (e) {
      Alert.alert('Error', (e as Error).message);
    }
  };

  const now = meta ? new Date(meta.clock.now).getTime() : Date.now();
  const upcoming = events.filter((e) => new Date(e.end).getTime() > now).slice(0, 8);

  return (
    <>
      <SectionLabel>Parking administration</SectionLabel>
      <Card style={{ borderColor: colors.info, borderWidth: 1.5 }}>
        <Segmented
          compact
          options={[{ value: 'lots', label: 'Lots' }, { value: 'reports', label: 'Reports' }, { value: 'audit', label: 'Audit log' }]}
          value={view}
          onChange={setView}
          style={{ marginBottom: 10 }}
        />

        {view === 'lots' && (
          <>
            <View style={styles.wrap}>
              {lots.map((l) => (
                <Chip key={l.id} label={l.name.replace(/ (Lot|Garage)$/, '')} active={lotId === l.id}
                  onPress={() => { setLotId(l.id); setCapacity(String(l.capacity)); setNote(l.admin_note ?? ''); }} />
              ))}
            </View>
            {lot ? (
              <>
                <Field label="Capacity" value={capacity} onChangeText={setCapacity} keyboardType="number-pad" />
                <Field label="Note shown to students" value={note} onChangeText={setNote} placeholder="Section B closed for repairs" />
                <Button small label="Save lot changes" onPress={saveLot} />
                <Field label="Closure / event title" value={title} onChangeText={setTitle} placeholder="Restriping" />
                <Field label="Hours from now" value={hours} onChangeText={setHours} keyboardType="decimal-pad" />
                <View style={{ flexDirection: 'row' }}>
                  <Button small variant="danger" label="Close lot" style={{ flex: 1, marginRight: 4 }} onPress={() => createEvent('closed')} />
                  <Button small variant="secondary" label="Reserve for event" style={{ flex: 1 }} onPress={() => createEvent('reserved')} />
                </View>
              </>
            ) : (
              <Muted>Pick a lot to change its capacity, post a note, or close / reserve it.</Muted>
            )}
            <Text style={[styles.label, { marginTop: 12 }]}>Current and upcoming restrictions</Text>
            {upcoming.length === 0 && <Muted>None</Muted>}
            {upcoming.map((e) => (
              <View key={e.id} style={[styles.between, { marginBottom: 6 }]}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.text, fontWeight: '600' }}>{e.title} ({e.effect})</Text>
                  <Muted>{new Date(e.start).toLocaleDateString()} {timeOf(e.start)}–{timeOf(e.end)} · {e.lot_ids.length} lot(s)</Muted>
                </View>
                <Text style={{ color: colors.danger, fontWeight: '600' }}
                  onPress={() => api.adminDeleteEvent(e.id).then(() => { loadEvents(); refreshLots(); })}>Remove</Text>
              </View>
            ))}
          </>
        )}

        {view === 'reports' && (
          <>
            <Muted style={{ marginBottom: 6 }}>Latest student reports. Rejected ones were stopped by the spam checks.</Muted>
            {reports.length === 0 && <Muted>No reports yet. Try "Send simulated reports" in the demo panel.</Muted>}
            {reports.map((r) => (
              <View key={r.id} style={styles.reportRow}>
                <Text style={{ fontSize: 15, marginRight: 8 }}>{r.accepted ? '✅' : '🚫'}</Text>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.text, fontWeight: '600' }}>
                    {r.kind === 'full' ? 'Lot full' : 'Leaving'} · {r.lot_name}
                  </Text>
                  <Muted>
                    {r.user_name ?? r.user_id} · {timeOf(r.created_at)}
                    {r.accepted ? ` · weight ${r.weight.toFixed(2)}` : ` · ${r.reason}`}
                  </Muted>
                </View>
              </View>
            ))}
          </>
        )}

        {view === 'audit' && (
          <>
            {audit.length === 0 && <Muted>No admin changes yet.</Muted>}
            {audit.map((a) => (
              <View key={a.id} style={styles.reportRow}>
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.text, fontWeight: '600' }}>{a.action.replace(/_/g, ' ')}</Text>
                  <Muted>{a.admin_id} · {new Date(a.created_at).toLocaleDateString()} {timeOf(a.created_at)}</Muted>
                  <Muted>{Object.entries(a.details).filter(([, v]) => v !== null && v !== undefined).map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : String(v)}`).join(' · ')}</Muted>
                </View>
              </View>
            ))}
          </>
        )}
      </Card>
    </>
  );
}

const styles = StyleSheet.create({
  header: { flexDirection: 'row', alignItems: 'center' },
  avatar: {
    width: 56, height: 56, borderRadius: 28, backgroundColor: colors.green, alignItems: 'center', justifyContent: 'center',
    marginRight: 14,
  },
  avatarText: { color: '#fff', fontSize: 20, fontWeight: '800' },
  name: { fontSize: 18, fontWeight: '800', color: colors.text },
  tags: { flexDirection: 'row', marginTop: 6 },
  tag: {
    backgroundColor: colors.greenLight, color: colors.greenDark, fontSize: 12, fontWeight: '700', paddingHorizontal: 8,
    paddingVertical: 3, borderRadius: 8, overflow: 'hidden', marginRight: 6,
  },
  cardTitle: { color: colors.text, fontWeight: '700', fontSize: 15 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap' },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginVertical: 4 },
  label: { fontSize: 13, color: colors.muted, marginBottom: 6 },
  eventRow: {
    flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 8,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border,
  },
  now: { backgroundColor: colors.danger, color: '#fff', fontSize: 10, fontWeight: '800' },
  reportRow: {
    flexDirection: 'row', alignItems: 'flex-start', paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border,
  },
});
