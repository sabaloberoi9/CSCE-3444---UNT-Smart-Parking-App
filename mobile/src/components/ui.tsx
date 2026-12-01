import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Animated, Easing, Pressable, StyleProp, StyleSheet, Text, TextInput, TextInputProps, TextStyle,
  View, ViewStyle,
} from 'react-native';

import type { LotStatus } from '../api/types';
import { colors, radius, shadow, statusColor, statusLabel } from '../theme';

/**
 * Shared building blocks. The interactive controls (Switch, Segmented, Chip) are drawn by the app instead of
 * using the platform's native widgets, so they look the same on iPhone and Android: fully rounded ends,
 * a soft shadow on the moving part, and a short eased animation instead of a hard jump.
 */

export function Card({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

export function Title({ children }: { children: React.ReactNode }) {
  return <Text style={styles.title}>{children}</Text>;
}

export function SectionLabel({ children }: { children: React.ReactNode }) {
  return <Text style={styles.section}>{children}</Text>;
}

export function Muted({ children, style }: { children: React.ReactNode; style?: StyleProp<TextStyle> }) {
  return <Text style={[styles.muted, style]}>{children}</Text>;
}

export function Button({
  label, onPress, variant = 'primary', disabled, loading, small, style,
}: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'danger' | 'demo';
  disabled?: boolean;
  loading?: boolean;
  small?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const bg = { primary: colors.green, secondary: colors.greenLight, danger: colors.danger, demo: colors.demo }[variant];
  const fg = variant === 'secondary' ? colors.greenDark : '#fff';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled, busy: !!loading }}
      onPress={onPress}
      disabled={disabled || loading}
      style={({ pressed }) => [
        styles.button,
        small && styles.buttonSmall,
        { backgroundColor: bg, opacity: disabled ? 0.45 : 1, transform: [{ scale: pressed ? 0.98 : 1 }] },
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator color={fg} />
      ) : (
        <Text style={[styles.buttonText, small && { fontSize: 13 }, { color: fg }]} numberOfLines={1}>{label}</Text>
      )}
    </Pressable>
  );
}

/** Small round icon button (close, star, swap). */
export function IconButton({ icon, onPress, label, active, style }: {
  icon: string; onPress: () => void; label: string; active?: boolean; style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={8}
      style={({ pressed }) => [styles.iconBtn, active && { backgroundColor: '#FFF4D6' }, pressed && { opacity: 0.7 }, style]}
    >
      <Text style={[styles.iconText, active && { color: '#C98A00' }]}>{icon}</Text>
    </Pressable>
  );
}

export function StatusPill({ status, free }: { status: LotStatus; free?: number }) {
  return (
    <View style={[styles.pill, { backgroundColor: statusColor[status] }]}>
      <Text style={styles.pillText}>
        {statusLabel[status]}{free !== undefined && status !== 'closed' ? ` · ${free} free` : ''}
      </Text>
    </View>
  );
}

/**
 * Pill-shaped filter / choice chip. `floating` adds a white background and shadow for chips that sit on top
 * of the map. Height is fixed and the radius is exactly half of it, so the ends are clean semicircles.
 */
export function Chip({ label, active, onPress, floating, style }: {
  label: string; active?: boolean; onPress: () => void; floating?: boolean; style?: StyleProp<ViewStyle>;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityState={{ selected: !!active }}
      style={({ pressed }) => [
        styles.chip,
        floating && styles.chipFloating,
        active && styles.chipActive,
        pressed && { opacity: 0.85, transform: [{ scale: 0.97 }] },
        style,
      ]}
    >
      <Text style={[styles.chipText, active && styles.chipTextActive]} numberOfLines={1}>{label}</Text>
    </Pressable>
  );
}

const TRACK_W = 52;
const TRACK_H = 32;
const THUMB = 26;
const INSET = (TRACK_H - THUMB) / 2;

/**
 * On/off switch. Replaces React Native's built-in Switch, whose square-cornered Android track and
 * un-shadowed thumb looked rough next to the rest of the app.
 *
 * It flips immediately when tapped (no wait for the server). If onValueChange returns a promise that
 * rejects (the save failed), the switch slides back to where it was.
 */
export function Switch({ value, onValueChange, disabled, accessibilityLabel }: {
  value: boolean; onValueChange: (v: boolean) => void | Promise<unknown>; disabled?: boolean; accessibilityLabel?: string;
}) {
  const [on, setOn] = useState(value);
  const anim = useRef(new Animated.Value(value ? 1 : 0)).current;

  useEffect(() => setOn(value), [value]);
  useEffect(() => {
    Animated.timing(anim, {
      toValue: on ? 1 : 0, duration: 200, easing: Easing.out(Easing.cubic), useNativeDriver: false,
    }).start();
  }, [on, anim]);

  const translateX = anim.interpolate({ inputRange: [0, 1], outputRange: [INSET, TRACK_W - THUMB - INSET] });
  const backgroundColor = anim.interpolate({ inputRange: [0, 1], outputRange: [colors.track, colors.green] });
  const thumbScale = anim.interpolate({ inputRange: [0, 0.5, 1], outputRange: [1, 0.92, 1] });

  const toggle = () => {
    if (disabled) return;
    const next = !on;
    setOn(next);
    const result: unknown = onValueChange(next);
    if (result instanceof Promise) result.catch(() => setOn(value));
  };

  return (
    <Pressable
      onPress={toggle}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: on, disabled: !!disabled }}
      hitSlop={10}
      disabled={disabled}
    >
      <Animated.View style={[styles.track, { backgroundColor, opacity: disabled ? 0.5 : 1 }]}>
        <Animated.View style={[styles.thumb, { transform: [{ translateX }, { scale: thumbScale }] }]} />
      </Animated.View>
    </Pressable>
  );
}

/** A settings row: label (and optional hint) on the left, switch on the right. The whole row is tappable. */
export function ToggleRow({ label, hint, value, onChange, last }: {
  label: string; hint?: string; value: boolean; onChange: (v: boolean) => void | Promise<unknown>; last?: boolean;
}) {
  return (
    <View style={[styles.toggleRow, !last && styles.toggleDivider]}>
      <View style={{ flex: 1, paddingRight: 12 }}>
        <Text style={styles.toggleLabel}>{label}</Text>
        {hint ? <Text style={styles.toggleHint}>{hint}</Text> : null}
      </View>
      <Switch value={value} onValueChange={onChange} accessibilityLabel={label} />
    </View>
  );
}

const SEG_PAD = 3;

/**
 * Segmented control with a sliding, rounded highlight. Used for Drive / Walk, Log in / Create account,
 * sort order and similar either-or choices (replaces pairs of chips that looked like separate buttons).
 */
export function Segmented<T extends string>({ options, value, onChange, style, compact }: {
  options: { value: T; label: string }[];
  value: T;
  onChange: (v: T) => void;
  style?: StyleProp<ViewStyle>;
  compact?: boolean;
}) {
  const [width, setWidth] = useState(0);
  const index = Math.max(0, options.findIndex((o) => o.value === value));
  const anim = useRef(new Animated.Value(index)).current;

  useEffect(() => {
    Animated.timing(anim, { toValue: index, duration: 220, easing: Easing.out(Easing.cubic), useNativeDriver: true }).start();
  }, [index, anim]);

  const segW = width > 0 ? (width - SEG_PAD * 2) / options.length : 0;
  const translateX = options.length > 1
    ? anim.interpolate({ inputRange: options.map((_, i) => i), outputRange: options.map((_, i) => i * segW) })
    : 0;
  const height = compact ? 34 : 40;

  return (
    <View
      style={[styles.segWrap, { height, borderRadius: height / 2 }, style]}
      onLayout={(e) => setWidth(e.nativeEvent.layout.width)}
      accessibilityRole="tablist"
    >
      {segW > 0 && (
        <Animated.View
          pointerEvents="none"
          style={[styles.segThumb, { width: segW, borderRadius: (height - SEG_PAD * 2) / 2, transform: [{ translateX }] }]}
        />
      )}
      {options.map((o) => {
        const active = o.value === value;
        return (
          <Pressable
            key={o.value}
            style={styles.segItem}
            onPress={() => onChange(o.value)}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            accessibilityLabel={o.label}
          >
            <Text style={[styles.segText, compact && { fontSize: 13 }, active && styles.segTextActive]} numberOfLines={1}>
              {o.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function Field(props: TextInputProps & { label: string }) {
  const { label, style, onFocus, onBlur, ...rest } = props;
  const [focused, setFocused] = useState(false);
  return (
    <View style={{ marginBottom: 10 }}>
      <Text style={styles.fieldLabel}>{label}</Text>
      <TextInput
        placeholderTextColor={colors.muted}
        style={[styles.input, focused && styles.inputFocused, style]}
        onFocus={(e) => { setFocused(true); onFocus?.(e); }}
        onBlur={(e) => { setFocused(false); onBlur?.(e); }}
        {...rest}
      />
    </View>
  );
}

export function ErrorText({ message }: { message: string | null }) {
  if (!message) return null;
  return <Text style={styles.error}>{message}</Text>;
}

export function Bar({ fraction, color }: { fraction: number; color: string }) {
  return (
    <View style={styles.barTrack}>
      <View style={[styles.barFill, { width: `${Math.max(2, Math.min(100, Math.round(fraction * 100)))}%`, backgroundColor: color }]} />
    </View>
  );
}

export const styles = StyleSheet.create({
  card: {
    backgroundColor: colors.card,
    borderRadius: radius.lg,
    padding: 14,
    marginBottom: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    ...shadow(1),
  },
  title: { fontSize: 24, fontWeight: '800', color: colors.text, marginBottom: 12 },
  section: { fontSize: 12, fontWeight: '700', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.6, marginTop: 8, marginBottom: 8 },
  muted: { color: colors.muted, fontSize: 13 },
  button: { borderRadius: radius.md, paddingVertical: 13, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', marginVertical: 4 },
  buttonSmall: { paddingVertical: 8, paddingHorizontal: 12, borderRadius: 10 },
  buttonText: { fontWeight: '700', fontSize: 15 },
  iconBtn: {
    width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.soft,
  },
  iconText: { fontSize: 17, color: colors.text },
  pill: { borderRadius: 11, height: 22, paddingHorizontal: 10, alignSelf: 'flex-start', justifyContent: 'center' },
  pillText: { color: '#fff', fontSize: 12, fontWeight: '700' },
  chip: {
    height: 34, borderRadius: 17, paddingHorizontal: 14, marginRight: 8, marginBottom: 8,
    backgroundColor: colors.soft, alignItems: 'center', justifyContent: 'center',
  },
  chipFloating: { backgroundColor: '#fff', ...shadow(1) },
  chipActive: { backgroundColor: colors.green },
  chipText: { color: colors.text, fontWeight: '600', fontSize: 13 },
  chipTextActive: { color: '#fff' },
  track: { width: TRACK_W, height: TRACK_H, borderRadius: TRACK_H / 2, justifyContent: 'center' },
  thumb: {
    width: THUMB, height: THUMB, borderRadius: THUMB / 2, backgroundColor: '#fff',
    shadowColor: '#000', shadowOpacity: 0.22, shadowRadius: 2.5, shadowOffset: { width: 0, height: 1.5 }, elevation: 3,
  },
  toggleRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 11 },
  toggleDivider: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  toggleLabel: { color: colors.text, fontSize: 15 },
  toggleHint: { color: colors.muted, fontSize: 12, marginTop: 2 },
  segWrap: { flexDirection: 'row', backgroundColor: colors.soft, padding: SEG_PAD },
  segThumb: { position: 'absolute', top: SEG_PAD, bottom: SEG_PAD, left: SEG_PAD, backgroundColor: '#fff', ...shadow(1) },
  segItem: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 6 },
  segText: { fontSize: 14, fontWeight: '600', color: colors.muted },
  segTextActive: { color: colors.greenDark, fontWeight: '700' },
  fieldLabel: { fontSize: 13, color: colors.muted, marginBottom: 5 },
  input: {
    borderWidth: 1, borderColor: colors.border, borderRadius: radius.md, paddingHorizontal: 12, paddingVertical: 11,
    backgroundColor: '#fff', color: colors.text, fontSize: 15,
  },
  inputFocused: { borderColor: colors.green },
  error: { color: colors.danger, marginVertical: 6 },
  row: { flexDirection: 'row', alignItems: 'center' },
  between: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  barTrack: { height: 8, borderRadius: 4, backgroundColor: colors.soft, overflow: 'hidden', marginVertical: 6 },
  barFill: { height: 8, borderRadius: 4 },
});
