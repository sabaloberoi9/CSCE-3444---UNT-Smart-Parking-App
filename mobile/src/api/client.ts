import Constants from 'expo-constants';
import type {
  AppNotification, AuditRow, Availability, Building, Bundle, CampusEvent, ClassItem, DayPlan, DestType, LatLng, LeaveBy,
  Lot, Meta, ModelInfo, Outlook, PermitType, Prediction, ProfileChanges, RecommendResult, ReportRow, Route, SavedParking,
  SearchResult, Session, User,
} from './types';

/**
 * API base URL. Order: EXPO_PUBLIC_API_URL -> the computer running `expo start` (port 8000).
 * A phone can't reach "localhost" on your computer, so the dev-server host is used.
 */
function resolveBaseUrl(): string {
  const fromEnv = process.env.EXPO_PUBLIC_API_URL;
  if (fromEnv) return fromEnv.replace(/\/$/, '');
  const hostUri = Constants.expoConfig?.hostUri; // e.g. "192.168.1.25:8081"
  const host = hostUri ? hostUri.split(':')[0] : 'localhost';
  return `http://${host}:8000`;
}

export const API_BASE = resolveBaseUrl();
const PREFIX = '/api/v1';

let authToken: string | null = null;
export function setToken(token: string | null) {
  authToken = token;
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function request<T>(method: string, path: string, body?: unknown, query?: Record<string, unknown>): Promise<T> {
  const qs = query
    ? '?' + Object.entries(query)
        .filter(([, v]) => v !== undefined && v !== null)
        .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
        .join('&')
    : '';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(`${API_BASE}${PREFIX}${path}${qs}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(authToken ? { Authorization: `Bearer ${authToken}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await res.text();
    let data: any = null; // eslint-disable-line @typescript-eslint/no-explicit-any
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { detail: text.slice(0, 200) || res.statusText }; // e.g. a plain-text 500 from the server
    }
    if (!res.ok) {
      const detail = data?.detail;
      const message = typeof detail === 'string' ? detail : Array.isArray(detail) ? detail[0]?.msg : res.statusText;
      throw new ApiError(message || 'Request failed', res.status);
    }
    return data as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw new ApiError(`Can't reach the server at ${API_BASE}. Is the backend running?`, 0);
  } finally {
    clearTimeout(timer);
  }
}

const toPoint = (p: LatLng) => ({ lat: p.lat, lng: p.lng });

export const api = {
  meta: () => request<Meta>('GET', '/meta'),
  // Authentication (FR-1)
  login: (email: string, password: string) => request<Session>('POST', '/auth/login', { email, password }),
  register: (name: string, email: string, password: string, permit: PermitType) =>
    request<Session>('POST', '/auth/register', { name, email, password, permit }),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>('POST', '/auth/change-password', {
      current_password: currentPassword, new_password: newPassword,
    }),
  // Profile (FR-15)
  me: () => request<User>('GET', '/me'),
  updateMe: (changes: ProfileChanges) => request<User>('PATCH', '/me', changes),

  bundle: (permit?: PermitType) => request<Bundle>('GET', '/bundle', undefined, { permit }),
  lots: (permit?: PermitType) => request<Lot[]>('GET', '/lots', undefined, { permit }),
  noPassOptions: () => request<Lot[]>('GET', '/lots/no-pass-options'),
  prediction: (lotId: string, at?: string) => request<Prediction>('GET', `/lots/${lotId}/prediction`, undefined, { at }),
  forecast: (lotId: string, hours = 4) => request<Prediction[]>('GET', `/lots/${lotId}/forecast`, undefined, { hours }),
  outlook: (lotId: string) => request<Outlook>('GET', `/lots/${lotId}/outlook`),
  model: () => request<ModelInfo>('GET', '/model'),
  buildings: () => request<Building[]>('GET', '/buildings'),
  search: (q: string) => request<SearchResult[]>('GET', '/search', undefined, { q }),
  events: () => request<CampusEvent[]>('GET', '/events'),
  upcomingEvents: () => request<CampusEvent[]>('GET', '/events', undefined, { upcoming: true }),

  recommend: (buildingId: string, origin: LatLng, opts: { accessible?: boolean; exclude?: string[] } = {}) =>
    request<RecommendResult>('POST', '/recommendations', {
      building_id: buildingId, origin: toPoint(origin), accessible: opts.accessible, exclude_lot_ids: opts.exclude ?? [],
    }),
  alternatives: (lotId: string, buildingId?: string) =>
    request<RecommendResult>('GET', `/lots/${lotId}/alternatives`, undefined, { building_id: buildingId }),
  /** FR-8 / FR-9: route with turn-by-turn maneuvers. destPoint.label names a point destination. */
  directions: (mode: 'drive' | 'walk', origin: LatLng, destType: DestType,
    destId?: string | null, accessible?: boolean, destPoint?: LatLng) =>
    request<Route>('POST', '/directions', {
      mode, origin: toPoint(origin), dest_type: destType, dest_id: destId ?? undefined, accessible,
      dest_point: destPoint ? { ...toPoint(destPoint), label: destPoint.label ?? undefined } : undefined,
    }),

  schedule: () => request<ClassItem[]>('GET', '/schedule'),
  addClass: (c: Omit<ClassItem, 'id' | 'building_name' | 'building_code'>) => request<ClassItem>('POST', '/schedule', c),
  deleteClass: (id: number) => request<{ ok: boolean }>('DELETE', `/schedule/${id}`),
  importIcs: (ics: string) => request<ClassItem[]>('POST', '/schedule/import-ics', { ics }),
  sampleIcs: () => request<{ ics: string }>('GET', '/schedule/sample-ics'),
  leaveBy: (origin?: LatLng) => request<LeaveBy | null>('GET', '/schedule/leave-by', undefined, origin ? toPoint(origin) : undefined),
  dayPlan: (day?: string) => request<DayPlan>('GET', '/schedule/day-plan', undefined, { day }),

  savedParking: () => request<SavedParking | null>('GET', '/saved-parking'),
  saveParking: (p: { lat: number; lng: number; lot_id?: string; level?: string; row?: string; note?: string }) =>
    request<SavedParking>('POST', '/saved-parking', p),
  clearSavedParking: () => request<{ ok: boolean }>('DELETE', '/saved-parking'),
  favorites: () => request<{ lots: string[]; buildings: string[] }>('GET', '/favorites'),
  setFavorite: (kind: 'lot' | 'building', itemId: string, on: boolean) =>
    request<{ lots: string[]; buildings: string[] }>('POST', '/favorites', { kind, item_id: itemId, on }),

  report: (lotId: string, kind: 'full' | 'leaving', loc: LatLng | null, demoSkipLocation = false) =>
    request<{ accepted: boolean; reason?: string; effect?: string }>('POST', '/reports', {
      lot_id: lotId, kind, lat: loc?.lat, lng: loc?.lng, demo_skip_location: demoSkipLocation,
    }),

  notifications: (unreadOnly = false) =>
    request<AppNotification[]>('GET', '/notifications', undefined, { unread_only: unreadOnly }),
  markRead: (ids?: number[]) => request<{ ok: boolean }>('POST', '/notifications/read', { ids }),

  // Admin (FR-14)
  adminUpdateLot: (lotId: string, capacity?: number, note?: string) =>
    request<Lot>('PATCH', `/admin/lots/${lotId}`, { capacity, note }),
  adminCreateEvent: (e: { title: string; effect: 'closed' | 'reserved'; lot_ids: string[]; start: string; end: string; type?: string }) =>
    request<CampusEvent>('POST', '/admin/events', e),
  adminDeleteEvent: (id: string) => request<{ ok: boolean }>('DELETE', `/admin/events/${id}`),
  adminReports: () => request<ReportRow[]>('GET', '/admin/reports'),
  adminAuditLog: () => request<AuditRow[]>('GET', '/admin/audit-log'),

  // Demo control panel (TR-67)
  demoClock: (body: { time?: string; speed?: number; advance_minutes?: number }) =>
    request<{ now: string; speed: number }>('POST', '/demo/clock', body),
  demoLot: (lotId: string, mode: 'full' | 'empty' | 'normal', minutes = 60) =>
    request<Availability>('POST', '/demo/lot', { lot_id: lotId, mode, minutes }),
  demoGameDay: () => request<CampusEvent>('POST', '/demo/game-day'),
  demoReports: (lotId: string, kind: 'full' | 'leaving' = 'full') =>
    request<{ user: string; accepted: boolean; reason?: string; effect?: string }[]>('POST', '/demo/reports', {
      lot_id: lotId, kind, count: 3, include_spam: true,
    }),
  demoReset: () => request<{ ok: boolean }>('POST', '/demo/reset'),
};
