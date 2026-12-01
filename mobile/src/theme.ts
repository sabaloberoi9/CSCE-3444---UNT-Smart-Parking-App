import type { LotStatus } from './api/types';

export const colors = {
  green: '#00853E', // UNT green
  greenDark: '#006A31',
  greenLight: '#E6F4EC',
  track: '#D9DFDB', // off state of switches and segmented controls
  soft: '#EEF2EF',
  bg: '#F6F7F6',
  card: '#FFFFFF',
  text: '#1B1F1C',
  muted: '#5F6B63',
  border: '#DDE3DF',
  danger: '#C62828',
  warning: '#E08A00',
  info: '#1565C0',
  demo: '#6A1B9A',
};

export const statusColor: Record<LotStatus, string> = {
  open: '#2E7D32',
  busy: '#9E9D24',
  nearly_full: '#E08A00',
  full: '#C62828',
  closed: '#616161',
};

export const statusLabel: Record<LotStatus, string> = {
  open: 'Open',
  busy: 'Busy',
  nearly_full: 'Nearly full',
  full: 'Full',
  closed: 'Closed',
};

export const INVALID_GRAY = '#9E9E9E';

/** Corner radii. Pills use half their height so the ends are perfect semicircles. */
export const radius = { sm: 8, md: 12, lg: 16, xl: 20 };

/** Soft drop shadow for floating cards, sheets and switch thumbs (iOS shadow + Android elevation). */
export function shadow(level: 1 | 2 | 3 = 1) {
  return {
    shadowColor: '#0B1F14',
    shadowOpacity: [0, 0.08, 0.14, 0.2][level],
    shadowRadius: [0, 3, 8, 14][level],
    shadowOffset: { width: 0, height: [0, 1, 3, 6][level] },
    elevation: [0, 2, 5, 9][level],
  };
}

export const lotKindLabel: Record<string, string> = {
  commuter: 'Commuter',
  resident: 'Resident',
  faculty: 'Faculty/Staff',
  garage: 'Garage',
  visitor: 'Visitor',
  remote: 'Remote',
};

export const CAMPUS_REGION = {
  latitude: 33.2105,
  longitude: -97.1505,
  latitudeDelta: 0.014,
  longitudeDelta: 0.014,
};

export function timeOf(iso: string): string {
  const d = new Date(iso);
  let h = d.getHours();
  const m = d.getMinutes().toString().padStart(2, '0');
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${m} ${ampm}`;
}

export function hm12(hhmm: string): string {
  const [hs, ms] = hhmm.split(':');
  let h = parseInt(hs, 10);
  const ampm = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${h}:${ms} ${ampm}`;
}

export function toLocalIso(d: Date): string {
  const pad = (n: number) => n.toString().padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function initials(name: string): string {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?';
}
