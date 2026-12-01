export type PermitType = 'commuter' | 'resident' | 'faculty_staff' | 'garage' | 'none';

export interface LatLng {
  lat: number;
  lng: number;
  label?: string | null;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: 'student' | 'visitor' | 'admin';
  permit: PermitType;
  permit_label: string;
  home: LatLng | null;
  accessible_routing: boolean;
  /** TR-67: true for the seeded demo accounts and admins while the server is in demo mode. */
  demo_controls?: boolean;
  notifications: {
    near_full: boolean;
    full: boolean;
    leave_by: boolean;
    quiet_start: string | null;
    quiet_end: string | null;
  };
}

export interface RoutingInfo {
  provider: string;
  status: string;
  offline_streets: { source: string; fetched_at: string | null; drive_nodes: number; walk_nodes: number; ways: number } | null;
  online_fallback: boolean;
}

export interface Meta {
  app: string;
  version?: string;
  demo_mode: boolean;
  data_source: string;
  prediction_method: string;
  prediction_label?: string;
  prediction_status?: 'ready' | 'training' | 'fallback';
  routing_provider: string;
  routing?: RoutingInfo;
  clock: { now: string; speed: number };
}

export interface Entrance {
  name: string;
  lat: number;
  lng: number;
  accessible: boolean;
}

export interface Building {
  id: string;
  name: string;
  code: string;
  aliases: string[];
  lat: number;
  lng: number;
  entrances: Entrance[];
}

export interface Poi {
  id: string;
  name: string;
  category: string;
  lat: number;
  lng: number;
}

export type LotStatus = 'open' | 'busy' | 'nearly_full' | 'full' | 'closed';

export interface Availability {
  lot_id: string;
  capacity: number;
  occupied: number;
  free: number;
  fraction: number;
  status: LotStatus;
  trend: 'filling' | 'emptying' | 'steady';
  reported_full: boolean;
  closed_reason: string | null;
  updated_at: string;
}

export interface PermitCheck {
  valid: boolean;
  reason: string;
  requires_payment: boolean;
  hourly_rate: number | null;
  event_title: string | null;
}

export interface Lot {
  id: string;
  name: string;
  kind: string;
  lat: number;
  lng: number;
  polygon: [number, number][];
  capacity: number;
  accessible_spaces: number;
  ev_chargers: number;
  pay_by_hour: boolean;
  hourly_rate: number | null;
  admin_note: string | null;
  /** FR-17: plain-English permit hours, e.g. "Commuter Student: Mon–Fri, 7:00 AM–7:00 PM". */
  rules_summary: string[];
  availability: Availability;
  permit?: PermitCheck;
}

export interface Bundle {
  generated_at: string;
  demo_mode: boolean;
  permit_types: Record<PermitType, string>;
  buildings: Building[];
  pois: Poi[];
  poi_categories: string[];
  lots: Lot[];
  events?: CampusEvent[];
}

export interface Recommendation {
  rank: number;
  lot_id: string;
  name: string;
  lat: number;
  lng: number;
  drive_minutes: number;
  walk_minutes: number;
  total_minutes: number;
  arrival_time: string;
  predicted_free: number;
  fill_probability: number;
  chance_of_space: number;
  current: Availability;
  permit: PermitCheck;
  entrance: Entrance;
  score: number;
  explanation: string;
}

export interface RecommendResult {
  building: { id: string; name: string; code: string };
  permit: PermitType;
  accessible: boolean;
  generated_at: string;
  prediction_method: string;
  prediction_label?: string;
  recommendations: Recommendation[];
  excluded: { lot_id: string; name: string; reason: string }[];
  instead_of?: { lot_id: string; name: string };
}

/** One turn-by-turn instruction (FR-8, FR-9). */
export interface Maneuver {
  type: 'depart' | 'turn' | 'continue' | 'arrive' | string;
  modifier: string | null;
  text: string;
  lat: number;
  lng: number;
  /** metres from this instruction to the next one */
  distance_m: number;
  /** metres from the start of the route */
  along_m: number;
}

export type DestType = 'lot' | 'building' | 'saved_parking' | 'point';

export interface Route {
  mode: 'drive' | 'walk';
  distance_m: number;
  duration_min: number;
  polyline: [number, number][];
  steps: string[];
  maneuvers: Maneuver[];
  /** osm = offline OpenStreetMap streets, osrm = online routing, estimate = straight-line estimate */
  provider: 'osm' | 'osrm' | 'estimate' | string;
  provider_label?: string;
  entrance: Entrance | null;
  eta: string;
  /** Where the route ends - used to re-route from a new GPS position. */
  destination?: { type: DestType; id: string | null; lat: number; lng: number; name: string };
  accessible?: boolean;
}

export interface Prediction {
  lot_id: string;
  at: string;
  minutes_ahead?: number;
  predicted_fraction: number;
  predicted_free: number;
  fill_probability: number;
  method: string;
}

/** FR-7: plain-English outlook for a lot. */
export interface Outlook {
  lot_id: string;
  name: string;
  generated_at: string;
  full_now: boolean;
  fills_at: string | null;
  frees_at: string | null;
  peak: { at: string; predicted_fraction: number; predicted_free: number };
  quietest: { at: string; predicted_fraction: number; predicted_free: number };
  summary: string;
  method: string;
  points: Prediction[];
}

export interface ModelInfo {
  method: string;
  label: string;
  status: 'ready' | 'training' | 'fallback';
  trained_at: string | null;
  uses_live_data: boolean;
  how_it_works: string[];
  metrics: null | {
    model?: string;
    headline?: {
      mae_spaces_30_min: number;
      mae_spaces_60_min: number;
      baseline_historical_average_30_min: number;
      improvement_vs_historical_average_30_min: string;
    };
    mae_spaces_by_horizon?: Record<string, number>[];
    test_weeks?: string;
  };
}

export interface ClassItem {
  id: number;
  course: string;
  title: string | null;
  building_id: string;
  building_name: string;
  building_code: string;
  room: string | null;
  days: string;
  start: string;
  end: string;
  start_dt?: string;
  end_dt?: string;
}

export interface LeaveBy {
  class: ClassItem;
  lot: Recommendation | null;
  leave_by?: string;
  minutes_until_leave?: number;
  breakdown?: { drive: number; walk: number; parking_search: number; buffer: number };
  message?: string;
}

export interface DayPlan {
  date: string;
  classes: ClassItem[];
  transitions: {
    from: string;
    to: string;
    gap_minutes: number;
    walk_minutes: number;
    status: 'ok' | 'tight' | 'too_short';
    message: string;
  }[];
}

export interface SavedParking {
  user_id: string;
  lot_id: string | null;
  lot_name?: string;
  lat: number;
  lng: number;
  level: string | null;
  row_label: string | null;
  note: string | null;
  saved_at: string;
}

export interface AppNotification {
  id: number;
  kind: 'lot_full' | 'lot_near_full' | 'leave_by';
  title: string;
  body: string;
  created_at: string;
  read: boolean;
  data: Record<string, string | null>;
}

export interface SearchResult {
  type: 'building' | 'poi';
  id: string;
  name: string;
  code?: string;
  category?: string;
  lat: number;
  lng: number;
  room?: string | null;
}

export interface CampusEvent {
  id: string;
  type: string;
  title: string;
  start: string;
  end: string;
  lot_ids: string[];
  effect: 'closed' | 'reserved';
  created_by: string | null;
  /** Only on `GET /events?upcoming=true` (now or in the next two weeks) and in the offline bundle. */
  active?: boolean;
  lot_names?: string[];
}

export type Session = { token: string; user: User };

export type ProfileChanges = Partial<{
  name: string;
  permit: PermitType;
  home: LatLng;
  accessible_routing: boolean;
  notifications: Partial<User['notifications']>;
}>;

export type TravelMode = 'drive' | 'walk';

/** Anything the From / To navigation selectors can point at. */
export interface Place {
  type: 'me' | 'home' | 'building' | 'lot' | 'poi';
  id: string;
  name: string;
  subtitle: string;
  lat: number;
  lng: number;
  room?: string | null;
}

export interface ReportRow {
  id: number;
  user_id: string;
  user_name: string | null;
  lot_id: string;
  lot_name: string;
  kind: 'full' | 'leaving';
  created_at: string;
  weight: number;
  accepted: boolean;
  reason: string | null;
}

export interface AuditRow {
  id: number;
  admin_id: string;
  action: string;
  details: Record<string, unknown>;
  created_at: string;
}
