import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';

import { api } from '../api/client';
import type { ClassItem, DayPlan, LeaveBy } from '../api/types';
import { Button, Card, Chip, ErrorText, Field, Muted, SectionLabel, Segmented, Title } from '../components/ui';
import { useApp } from '../state/AppContext';
import { colors, hm12, timeOf } from '../theme';

const DAY_OPTIONS = ['M', 'T', 'W', 'R', 'F'];
const DAY_NAMES: Record<string, string> = { M: 'Mon', T: 'Tue', W: 'Wed', R: 'Thu', F: 'Fri', S: 'Sat', U: 'Sun' };

/** FR-2 class schedule, FR-24 leave-by, FR-25 multi-class day planning. */
/** "9:05" or "09:05" -> "09:05"; anything that isn't a real 24-hour time -> null. */
export function normalizeTime(value: string): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, '0')}:${m[2]}`;
}

export default function ScheduleScreen() {
  const { location, bundle, setDestination, setTrip, setTab, setTripOrigin, meta } = useApp();
  const [classes, setClasses] = useState<ClassItem[]>([]);
  const [leave, setLeave] = useState<LeaveBy | null>(null);
  const [plan, setPlan] = useState<DayPlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ course: '', building_id: '', room: '', days: 'MWF', start: '09:00', end: '09:50' });

  // GPS updates every few seconds; only re-plan when you've moved a few hundred metres (FR-24)
  const locRef = useRef(location);
  useEffect(() => { locRef.current = location; }, [location]);
  const locKey = location ? `${location.lat.toFixed(3)},${location.lng.toFixed(3)}` : 'none';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const here = locRef.current;
      const [c, l, p] = await Promise.all([api.schedule(), api.leaveBy(here ?? undefined).catch(() => null), api.dayPlan()]);
      setClasses(c);
      setLeave(l);
      setPlan(p);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
    // reload when the demo clock jumps or you've moved
  }, [load, meta?.clock.now.slice(0, 13), locKey]);

  const goPark = (c: ClassItem) => {
    setTrip(null);
    setTripOrigin(null);
    setDestination({ buildingId: c.building_id, room: c.room, label: `${c.course} · ${c.building_name}` });
    setTab('plan');
  };

  const add = async () => {
    setError(null);
    // FR-2: check the times here, so a typo like "25:00" or "9:75" never reaches the server
    const start = normalizeTime(form.start);
    const end = normalizeTime(form.end);
    if (!start || !end) {
      setError('Enter the start and end as 24-hour times, for example 09:30 or 14:00.');
      return;
    }
    if (start >= end) {
      setError('The class has to end after it starts.');
      return;
    }
    try {
      await api.addClass({ ...form, title: null, room: form.room || null, start, end });
      setAdding(false);
      setForm({ course: '', building_id: '', room: '', days: 'MWF', start: '09:00', end: '09:50' });
      load();
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const remove = (c: ClassItem) =>
    Alert.alert(`Remove ${c.course}?`, undefined, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove', style: 'destructive', onPress: () => api.deleteClass(c.id).then(load) },
    ]);

  const toggleDay = (d: string) =>
    setForm((f) => ({ ...f, days: f.days.includes(d) ? f.days.replace(d, '') : DAY_OPTIONS.filter((x) => f.days.includes(x) || x === d).join('') }));

  return (
    <ScrollView style={{ flex: 1, backgroundColor: colors.bg }} contentContainerStyle={{ padding: 14 }}
      refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />} keyboardShouldPersistTaps="handled"
      automaticallyAdjustKeyboardInsets>
      <Title>Classes</Title>

      {leave?.lot && leave.leave_by && (
        <Card style={{ borderColor: colors.green, borderWidth: 2 }}>
          <SectionLabel>Next class</SectionLabel>
          <Text style={styles.h2}>{leave.class.course} · {leave.class.building_name}{leave.class.room ? ` ${leave.class.room}` : ''}</Text>
          <Muted>Starts {leave.class.start_dt ? timeOf(leave.class.start_dt) : hm12(leave.class.start)}</Muted>
          <Text style={styles.leaveBy}>Leave by {timeOf(leave.leave_by)}</Text>
          <Muted>
            {leave.minutes_until_leave !== undefined && leave.minutes_until_leave >= 0
              ? `in ${formatMinutes(leave.minutes_until_leave)} · `
              : 'You should leave now · '}
            park at {leave.lot.name} ({Math.round(leave.lot.chance_of_space * 100)}% chance of a space)
          </Muted>
          {leave.breakdown && (
            <Muted style={{ marginTop: 4 }}>
              {leave.breakdown.drive.toFixed(0)} min drive + {leave.breakdown.parking_search.toFixed(0)} min parking +
              {' '}{leave.breakdown.walk.toFixed(0)} min walk + {leave.breakdown.buffer} min buffer
            </Muted>
          )}
          <Button label="Start trip" onPress={() => goPark(leave.class)} />
        </Card>
      )}

      {plan && plan.transitions.length > 0 && (
        <>
          <SectionLabel>Today between classes</SectionLabel>
          {plan.transitions.map((t, i) => (
            <Card key={i} style={t.status !== 'ok' ? { borderColor: t.status === 'tight' ? colors.warning : colors.danger } : undefined}>
              <Text style={styles.h3}>{t.from} → {t.to}</Text>
              <Text style={{ color: t.status === 'ok' ? colors.greenDark : t.status === 'tight' ? colors.warning : colors.danger }}>
                {t.status === 'ok' ? '✓ ' : '⚠️ '}{t.message}
              </Text>
            </Card>
          ))}
        </>
      )}

      <SectionLabel>My schedule</SectionLabel>
      {classes.length === 0 && <Card><Muted>No classes yet. Add them below.</Muted></Card>}
      {classes.map((c) => (
        <Card key={c.id}>
          <View style={styles.between}>
            <View style={{ flex: 1 }}>
              <Text style={styles.h3}>{c.course}{c.title ? ` · ${c.title}` : ''}</Text>
              <Muted>
                {c.days.split('').map((d) => DAY_NAMES[d]).join('/')} · {hm12(c.start)}–{hm12(c.end)} · {c.building_code}{c.room ? ` ${c.room}` : ''}
              </Muted>
            </View>
            <Button small variant="secondary" label="Park" onPress={() => goPark(c)} />
          </View>
          <Text onPress={() => remove(c)} style={{ color: colors.danger, marginTop: 6, fontSize: 13 }}>Remove</Text>
        </Card>
      ))}

      <SectionLabel>Import from your calendar</SectionLabel>
      <ImportCard onImported={load} />

      {adding ? (
        <Card>
          <SectionLabel>Add a class</SectionLabel>
          <Field label="Course" value={form.course} onChangeText={(v) => setForm({ ...form, course: v })} placeholder="CSCE 3444" autoCapitalize="characters" />
          <Text style={styles.label}>Building</Text>
          <View style={styles.wrap}>
            {(bundle?.buildings ?? []).map((b) => (
              <Chip key={b.id} label={b.code} active={form.building_id === b.id} onPress={() => setForm({ ...form, building_id: b.id })} />
            ))}
          </View>
          <Field label="Room" value={form.room} onChangeText={(v) => setForm({ ...form, room: v })} placeholder="B185" />
          <Text style={styles.label}>Days</Text>
          <View style={styles.wrap}>
            {DAY_OPTIONS.map((d) => <Chip key={d} label={DAY_NAMES[d]} active={form.days.includes(d)} onPress={() => toggleDay(d)} />)}
          </View>
          <View style={styles.row}>
            <View style={{ flex: 1, marginRight: 8 }}>
              <Field label="Start (24h HH:MM)" value={form.start} onChangeText={(v) => setForm({ ...form, start: v })} />
            </View>
            <View style={{ flex: 1 }}>
              <Field label="End (24h HH:MM)" value={form.end} onChangeText={(v) => setForm({ ...form, end: v })} />
            </View>
          </View>
          <ErrorText message={error} />
          <Button label="Save class" onPress={add} disabled={!form.course || !form.building_id || !form.days} />
          <Button label="Cancel" variant="secondary" onPress={() => setAdding(false)} />
        </Card>
      ) : (
        <Button label="+ Add a class" variant="secondary" onPress={() => setAdding(true)} />
      )}
      <View style={{ height: 24 }} />
    </ScrollView>
  );
}

/**
 * FR-2: bring in a class schedule from a calendar (.ics) file. Paste the file's text, give a link
 * (e.g. a calendar subscription URL), or try the sample. Each class's LOCATION must start with a building
 * code such as "GAB 105". Importing the same calendar twice doesn't create duplicates.
 */
function ImportCard({ onImported }: { onImported: () => void }) {
  const [how, setHow] = useState<'paste' | 'link' | 'sample'>('sample');
  const [text, setText] = useState('');
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async () => {
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      let ics = text;
      if (how === 'sample') ics = (await api.sampleIcs()).ics;
      if (how === 'link') {
        const res = await fetch(url.trim().replace(/^webcal:/i, 'https:'));
        if (!res.ok) throw new Error(`Couldn't download the calendar (HTTP ${res.status})`);
        ics = await res.text();
      }
      const added = await api.importIcs(ics);
      setResult(added.length
        ? `Added ${added.length} class${added.length === 1 ? '' : 'es'}: ${added.map((c) => c.course).join(', ')}`
        : 'Nothing new to add. These classes are already on your schedule, or their locations have no building code.');
      setText('');
      onImported();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <Segmented
        compact
        options={[{ value: 'sample', label: 'Sample' }, { value: 'paste', label: 'Paste .ics' }, { value: 'link', label: 'From a link' }]}
        value={how}
        onChange={(v) => { setHow(v); setResult(null); setError(null); }}
        style={{ marginBottom: 10 }}
      />
      {how === 'sample' && <Muted style={{ marginBottom: 6 }}>Adds three demo classes (CSCE 3444, EENG 2710, CSCE 2100) from a sample UNT calendar.</Muted>}
      {how === 'paste' && (
        <Field label="Calendar text" value={text} onChangeText={setText} multiline placeholder="BEGIN:VCALENDAR…"
          autoCapitalize="none" autoCorrect={false} style={{ minHeight: 110, textAlignVertical: 'top' }} />
      )}
      {how === 'link' && (
        <Field label="Calendar link (.ics or webcal://)" value={url} onChangeText={setUrl} autoCapitalize="none"
          autoCorrect={false} keyboardType="url" placeholder="https://…/schedule.ics" />
      )}
      <ErrorText message={error} />
      {result && <Text style={{ color: colors.greenDark, marginVertical: 4 }}>{result}</Text>}
      <Button
        label={how === 'sample' ? 'Import sample calendar' : 'Import classes'}
        onPress={run}
        loading={busy}
        disabled={(how === 'paste' && !text.trim()) || (how === 'link' && !url.trim())}
      />
    </Card>
  );
}

function formatMinutes(m: number): string {
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return `${h} hr ${m % 60} min`;
}

const styles = StyleSheet.create({
  h2: { fontSize: 17, fontWeight: '700', color: colors.text },
  h3: { fontSize: 15, fontWeight: '700', color: colors.text },
  leaveBy: { fontSize: 28, fontWeight: '800', color: colors.green, marginVertical: 6 },
  label: { fontSize: 13, color: colors.muted, marginBottom: 6 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', marginBottom: 6 },
  row: { flexDirection: 'row' },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
});
