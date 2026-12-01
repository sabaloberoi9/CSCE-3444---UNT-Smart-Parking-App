"""ParkingService: the application logic behind every API endpoint.

Kept free of web-framework code so it can be tested directly (see tests/).
"""

from __future__ import annotations

import difflib
import json
import re
import secrets
import threading
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from app.campus import BUILDINGS, BUILDINGS_BY_ID, LOTS, LOTS_BY_ID, PERMIT_TYPES, POI_CATEGORIES, POIS
from app.config import Settings
from app.services.clock import SimClock
from app.services.db import Database
from app.services.geo import haversine_m
from app.services.live import LiveParking
from app.services.permits import active_events, check_permit, describe_rules
from app.services.prediction import Predictor
from app.services.routing import Router, best_entrance
from app.services.security import create_token, hash_password, verify_password

DAY_LETTERS = {"M": 0, "T": 1, "W": 2, "R": 3, "F": 4, "S": 5, "U": 6}

try:
    from zoneinfo import ZoneInfo
    CAMPUS_TZ: Any = ZoneInfo("America/Chicago")
except Exception:  # noqa: BLE001 - no tz database: fall back to Central Standard Time
    CAMPUS_TZ = timezone(timedelta(hours=-6))
# "auto" demo start: a weekday at 9:15 AM, about 20 minutes before Alex has to leave for the 10:00 class,
# so the leave-by card and its alert (FR-24) are still ahead when a demo begins.
DEMO_START_HOUR, DEMO_START_MINUTE = 9, 15
UPCOMING_EVENT_DAYS = 14
ARRIVAL_BUFFER_MIN = 5
MAX_SEARCH_MIN = 8  # extra minutes circling if the lot turns out full
PAY_PENALTY_MIN = 6  # pass holders prefer lots their pass already covers
REPORT_RADIUS_M = 400
REPORT_WINDOW_MIN = 15
REPORT_FULL_WEIGHT = 2.0
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$")
HM_RE = re.compile(r"^([01]\d|2[0-3]):[0-5]\d$")
MIN_PASSWORD = 8


class ServiceError(Exception):
    def __init__(self, message: str, status: int = 400) -> None:
        super().__init__(message)
        self.message = message
        self.status = status


def _hm(s: str) -> tuple[int, int]:
    h, m = s.split(":")
    return int(h), int(m)


def _in_quiet_hours(user: dict[str, Any], t: datetime) -> bool:
    qs, qe = user.get("quiet_start"), user.get("quiet_end")
    if not qs or not qe:
        return False
    now_m = t.hour * 60 + t.minute
    s = _hm(qs)[0] * 60 + _hm(qs)[1]
    e = _hm(qe)[0] * 60 + _hm(qe)[1]
    return s <= now_m < e if s <= e else (now_m >= s or now_m < e)


def demo_start_time(setting: str, today: datetime | None = None) -> datetime:
    now = (today or datetime.now()).replace(microsecond=0)
    if setting == "now":
        return now
    if setting != "auto":
        return datetime.fromisoformat(setting)
    day = now.date()
    while day.weekday() >= 5:
        day += timedelta(days=1)
    return datetime(day.year, day.month, day.day, DEMO_START_HOUR, DEMO_START_MINUTE)


class ParkingService:
    def __init__(self, settings: Settings, clock: SimClock | None = None, reset: bool = False) -> None:
        self.settings = settings
        self.clock = clock or SimClock(demo_start_time(settings.demo_start) if settings.demo_mode else None)
        settings.data_dir.mkdir(parents=True, exist_ok=True)
        self.db = Database(settings.db_path)
        self.demo_user_ids = self._seeded_user_ids()
        if reset:
            self.db.reset_and_seed(settings.data_dir)
        else:
            self.db.seed(settings.data_dir)
        self.prediction_status = "fallback"
        self.reload_predictor()
        self.router = Router(settings.routing_provider, settings.osrm_url, settings.osrm_foot_url,
                             settings.osm_path, settings.routing_online)
        self.live = LiveParking(self.clock.now())
        self._last_alert_check: datetime | None = None
        self._tick_lock = threading.Lock()
        for o in self.db.query("SELECT lot_id, capacity FROM lot_overrides WHERE capacity IS NOT NULL"):
            self.live.set_capacity(o["lot_id"], o["capacity"])
        self.live.snap(self.clock.now(), set(self.closed_lots(self.clock.now())))

    # ======================================================================
    # Users, login, profile (FR-1, FR-15, TR-2, TR-3, TR-62)
    # ======================================================================
    def _seeded_user_ids(self) -> set[str]:
        """Ids of the simulated demo accounts in data/users.json (TR-62)."""
        try:
            return {u["id"] for u in json.loads((self.settings.data_dir / "users.json").read_text())}
        except (OSError, ValueError, KeyError, TypeError):
            return set()

    def _session(self, row: dict[str, Any]) -> dict[str, Any]:
        token = create_token(row["id"], row["role"], self.settings.jwt_secret, self.settings.jwt_hours)
        return {"token": token, "user": self.public_user(row)}

    def login(self, email: str, password: str) -> dict[str, Any]:
        row = self.db.one("SELECT * FROM users WHERE lower(email) = lower(?)", (email.strip(),))
        if not row or not verify_password(password, row["password_hash"]):
            raise ServiceError("Invalid email or password", 401)
        return self._session(row)

    def register(self, name: str, email: str, password: str, permit: str = "none") -> dict[str, Any]:
        """Create a local account and log it in. UNT single sign-on would replace this later."""
        name, email = name.strip(), email.strip().lower()
        if not name:
            raise ServiceError("Name is required")
        if not EMAIL_RE.match(email):
            raise ServiceError("Enter a valid email address")
        if len(password) < MIN_PASSWORD:
            raise ServiceError(f"Password must be at least {MIN_PASSWORD} characters")
        if permit not in PERMIT_TYPES:
            raise ServiceError(f"Unknown permit type. Choose one of: {', '.join(PERMIT_TYPES)}")
        if self.db.one("SELECT id FROM users WHERE lower(email) = ?", (email,)):
            raise ServiceError("An account with that email already exists", 409)
        user_id = f"u_{secrets.token_hex(4)}"
        role = "visitor" if permit == "none" else "student"
        self.db.execute(
            "INSERT INTO users (id, email, name, role, password_hash, permit) VALUES (?,?,?,?,?,?)",
            (user_id, email, name, role, hash_password(password), permit),
        )
        return self._session(self.get_user(user_id))

    def change_password(self, user_id: str, current: str, new: str) -> None:
        row = self.get_user(user_id)
        if not verify_password(current, row["password_hash"]):
            raise ServiceError("Current password is incorrect")
        if len(new) < MIN_PASSWORD:
            raise ServiceError(f"Password must be at least {MIN_PASSWORD} characters")
        if current == new:
            raise ServiceError("New password must be different from the current one")
        self.db.execute("UPDATE users SET password_hash = ? WHERE id = ?", (hash_password(new), user_id))

    def get_user(self, user_id: str) -> dict[str, Any]:
        row = self.db.one("SELECT * FROM users WHERE id = ?", (user_id,))
        if not row:
            raise ServiceError("User not found", 404)
        return row

    def can_use_demo(self, row: dict[str, Any]) -> bool:
        """TR-67: the demo control panel (clock, fill lot, game day, reset) is for the seeded demo accounts
        and parking administrators. Accounts people create themselves can't reset everyone's data."""
        return self.settings.demo_mode and (row["role"] == "admin" or row["id"] in self.demo_user_ids)

    def public_user(self, row: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": row["id"], "email": row["email"], "name": row["name"], "role": row["role"],
            "demo_controls": self.can_use_demo(row),
            "permit": row["permit"], "permit_label": PERMIT_TYPES.get(row["permit"], row["permit"]),
            "home": {"lat": row["home_lat"], "lng": row["home_lng"], "label": row["home_label"]}
            if row["home_lat"] is not None else None,
            "accessible_routing": bool(row["accessible_routing"]),
            "notifications": {
                "near_full": bool(row["notify_near_full"]), "full": bool(row["notify_full"]),
                "leave_by": bool(row["notify_leave_by"]),
                "quiet_start": row["quiet_start"], "quiet_end": row["quiet_end"],
            },
        }

    def update_profile(self, user_id: str, changes: dict[str, Any]) -> dict[str, Any]:
        user = self.get_user(user_id)
        fields: dict[str, Any] = {}
        if changes.get("name") is not None:
            name = changes["name"].strip()
            if not name:
                raise ServiceError("Name can't be empty")
            fields["name"] = name
        if "permit" in changes and changes["permit"] is not None:
            if changes["permit"] not in PERMIT_TYPES:
                raise ServiceError(f"Unknown permit type. Choose one of: {', '.join(PERMIT_TYPES)}")
            fields["permit"] = changes["permit"]
            if user["role"] != "admin":
                fields["role"] = "visitor" if changes["permit"] == "none" else "student"
        if changes.get("home"):
            fields["home_lat"] = changes["home"]["lat"]
            fields["home_lng"] = changes["home"]["lng"]
            fields["home_label"] = changes["home"].get("label") or "Home"
        if changes.get("accessible_routing") is not None:
            fields["accessible_routing"] = int(bool(changes["accessible_routing"]))
        notif = changes.get("notifications") or {}
        for key, col in (("near_full", "notify_near_full"), ("full", "notify_full"), ("leave_by", "notify_leave_by")):
            if notif.get(key) is not None:
                fields[col] = int(bool(notif[key]))
        for key in ("quiet_start", "quiet_end"):
            if key in notif:
                val = notif[key]
                if val and not HM_RE.match(val):
                    raise ServiceError(f"{key.replace('_', ' ').capitalize()} must be HH:MM (24-hour)")
                fields[key] = val or None
        if fields:
            sets = ", ".join(f"{k} = ?" for k in fields)
            self.db.execute(f"UPDATE users SET {sets} WHERE id = ?", (*fields.values(), user_id))
        return self.public_user(self.get_user(user_id))

    # ======================================================================
    # Events, closures, permits (FR-16 .. FR-19)
    # ======================================================================
    def events(self) -> list[dict[str, Any]]:
        rows = self.db.query('SELECT * FROM events ORDER BY start')
        for r in rows:
            r["lot_ids"] = json.loads(r["lot_ids"])
        return rows

    def upcoming_events(self, days: int = UPCOMING_EVENT_DAYS) -> list[dict[str, Any]]:
        """FR-19: closures and game days that are happening now or start within `days` days."""
        now = self.clock.now()
        horizon = now + timedelta(days=days)
        out = []
        for e in self.events():
            start, end = datetime.fromisoformat(e["start"]), datetime.fromisoformat(e["end"])
            if end <= now or start > horizon:
                continue
            out.append({**e, "active": start <= now < end,
                        "lot_names": [LOTS_BY_ID[lid]["name"] for lid in e["lot_ids"] if lid in LOTS_BY_ID]})
        return out

    def closed_lots(self, t: datetime) -> dict[str, str]:
        events = self.events()
        out = {}
        for lot in LOTS:
            for e in active_events(events, lot["id"], t):
                out[lot["id"]] = (f"Closed: {e['title']}" if e["effect"] == "closed"
                                  else f"Reserved for {e['title']}")
        return out

    def permit_check(self, lot_id: str, permit: str, t: datetime, events: list | None = None) -> dict[str, Any]:
        return check_permit(lot_id, permit, t, events if events is not None else self.events()).to_dict()

    # ======================================================================
    # Lots and availability (FR-4, FR-5, FR-12)
    # ======================================================================
    def _require_lot(self, lot_id: str) -> dict[str, Any]:
        if lot_id not in LOTS_BY_ID:
            raise ServiceError("Parking lot not found", 404)
        return LOTS_BY_ID[lot_id]

    def availability(self, lot_id: str, now: datetime | None = None, closed: dict | None = None) -> dict[str, Any]:
        now = now or self.clock.now()
        closed = closed if closed is not None else self.closed_lots(now)
        return self.live.snapshot(lot_id, now, closed.get(lot_id))

    def lots_view(self, permit: str | None = None) -> list[dict[str, Any]]:
        now = self.clock.now()
        events = self.events()
        closed = self.closed_lots(now)
        overrides = {o["lot_id"]: o for o in self.db.query("SELECT * FROM lot_overrides")}
        out = []
        for lot in LOTS:
            item = {k: lot[k] for k in ("id", "name", "kind", "lat", "lng", "polygon", "accessible_spaces",
                                         "ev_chargers", "pay_by_hour", "hourly_rate")}
            item["capacity"] = self.live.lots[lot["id"]].capacity
            item["admin_note"] = overrides.get(lot["id"], {}).get("note")
            item["rules_summary"] = describe_rules(lot["id"])
            item["availability"] = self.live.snapshot(lot["id"], now, closed.get(lot["id"]))
            if permit:
                item["permit"] = check_permit(lot["id"], permit, now, events).to_dict()
            out.append(item)
        return out

    def no_pass_options(self) -> list[dict[str, Any]]:
        """FR-18: lots a visitor with no pass can use right now."""
        return [lot for lot in self.lots_view("none") if lot["permit"]["valid"]]

    def _recent_fractions(self, now: datetime) -> dict[str, float]:
        """Each lot's occupancy 15 minutes ago, for the prediction model's trend term."""
        out = {}
        for lot in LOTS:
            f = self.live.fraction_at(lot["id"], now - timedelta(minutes=15))
            if f is not None:
                out[lot["id"]] = f
        return out

    def _predict(self, requests: list[tuple[str, datetime]]) -> list[dict[str, Any]]:
        """FR-7: batch prediction for (lot, time) pairs using live data, closures and recent reports."""
        now = self.clock.now()
        live_frac = {lot["id"]: self.live.fraction(lot["id"]) for lot in LOTS}
        capacity = {lid: st.capacity for lid, st in self.live.lots.items()}
        recent = self._recent_fractions(now)
        events = self.events()
        reported_full = {lid for lid in {r[0] for r in requests} if self.live.snapshot(lid, now)["reported_full"]}
        # Closures depend on the time asked about; reports only count for the next few minutes.
        unavailable_at: set[tuple[str, datetime]] = set()
        for lot_id, at in requests:
            if active_events(events, lot_id, at) or (
                    lot_id in reported_full and (at - now) <= timedelta(minutes=REPORT_WINDOW_MIN)):
                unavailable_at.add((lot_id, at))
        # One call for every time point: the model runs once for a whole forecast.
        preds = self.predictor.predict_many(requests, now, live_frac, capacity, None, recent, unavailable_at)
        return [p.to_dict() for p in preds]

    def predict_lot(self, lot_id: str, at: datetime) -> dict[str, Any]:
        self._require_lot(lot_id)
        return self._predict([(lot_id, at)])[0]

    def lot_forecast(self, lot_id: str, hours: int = 4, step_min: int = 30) -> list[dict[str, Any]]:
        self._require_lot(lot_id)
        now = self.clock.now()
        return self._predict([(lot_id, now + timedelta(minutes=m)) for m in range(0, hours * 60 + 1, step_min)])

    def lot_outlook(self, lot_id: str, hours: int = 6) -> dict[str, Any]:
        """FR-7: when the lot is likely to fill or free up, and when it is busiest, in plain English."""
        lot = self._require_lot(lot_id)
        now = self.clock.now()
        points = self.lot_forecast(lot_id, hours, 15)
        closed = self.closed_lots(now)
        full_now = points[0]["fill_probability"] >= 0.5
        fills_at = frees_at = None
        for p in points[1:]:
            if not full_now and fills_at is None and p["fill_probability"] >= 0.5:
                fills_at = p["at"]
            if full_now and frees_at is None and p["fill_probability"] < 0.5:
                frees_at = p["at"]
        peak = max(points, key=lambda p: p["predicted_fraction"])
        quiet = min(points, key=lambda p: p["predicted_fraction"])

        def hm(iso: str) -> str:
            t = datetime.fromisoformat(iso)
            return f"{t.hour % 12 or 12}:{t.minute:02d} {'AM' if t.hour < 12 else 'PM'}"

        if lot_id in closed:
            summary = f"Closed now ({closed[lot_id]})."
        elif full_now:
            summary = (f"Full now. Spaces should open up around {hm(frees_at)}." if frees_at
                       else f"Full now and likely to stay full for the next {hours} hours.")
        elif fills_at:
            mins = round((datetime.fromisoformat(fills_at) - now).total_seconds() / 60)
            summary = f"Likely full by about {hm(fills_at)} (in ~{mins} min). Get there early or pick another lot."
        elif peak["predicted_fraction"] >= 0.85:
            summary = f"Busy but not expected to fill. Busiest around {hm(peak['at'])} " \
                      f"(about {round(peak['predicted_fraction'] * 100)}% full)."
        else:
            summary = f"Plenty of space expected for the next {hours} hours."
        return {
            "lot_id": lot_id,
            "name": lot["name"],
            "generated_at": now.isoformat(timespec="minutes"),
            "full_now": full_now,
            "fills_at": fills_at,
            "frees_at": frees_at,
            "peak": {"at": peak["at"], "predicted_fraction": peak["predicted_fraction"],
                     "predicted_free": peak["predicted_free"]},
            "quietest": {"at": quiet["at"], "predicted_fraction": quiet["predicted_fraction"],
                         "predicted_free": quiet["predicted_free"]},
            "summary": summary,
            "method": self.predictor.method,
            "points": points,
        }

    def model_info(self) -> dict[str, Any]:
        """TR-70: what model is serving predictions and how accurate it was on held-out weeks."""
        metrics = model_metrics(self.settings.model_path.parent / "metrics.json")
        info = self.predictor.info()
        info["status"] = self.prediction_status
        info["metrics"] = metrics
        info["how_it_works"] = [
            "A gradient-boosting model learned how full each lot normally is from 16 weeks of (simulated) "
            "history: lot, weekday, time of day, week of semester, holidays and game days.",
            "A second stage, learned from the same history, adjusts that for what the lot is doing right "
            "now: how much fuller or emptier than normal it is, and whether it is filling or emptying.",
            "The forecast spread grows with the time ahead; the chance a lot is full when you arrive comes "
            "from that spread.",
        ]
        return info

    def reload_predictor(self) -> None:
        self.predictor = Predictor(self.settings.model_path, self.settings.data_dir / "history.csv")
        self.prediction_status = "ready" if self.predictor.model is not None else "fallback"

    # ======================================================================
    # Recommendations (FR-6, FR-7, FR-11, FR-16, FR-26)
    # ======================================================================
    def recommend(
        self,
        permit: str,
        origin: tuple[float, float],
        building_id: str,
        accessible: bool = False,
        arrive_at: datetime | None = None,
        exclude: set[str] | None = None,
        limit: int = 5,
    ) -> dict[str, Any]:
        if building_id not in BUILDINGS_BY_ID:
            raise ServiceError("Building not found", 404)
        if permit not in PERMIT_TYPES:
            raise ServiceError("Unknown permit type")
        now = self.clock.now()
        exclude = exclude or set()
        events = self.events()
        building = BUILDINGS_BY_ID[building_id]

        candidates = []
        excluded = []
        open_lots = [lot for lot in LOTS if lot["id"] not in exclude]
        # One search from the origin to every lot (FR-6, FR-26)
        drive_mins = self.router.estimate_many("drive", origin, [(lot["lat"], lot["lng"]) for lot in open_lots])
        entrances = {lot["id"]: best_entrance(building_id, (lot["lat"], lot["lng"]), accessible) for lot in open_lots}
        # One walking search per entrance used (walking is the same in both directions)
        walk_mins: dict[str, float] = {}
        by_entrance: dict[str, list[dict[str, Any]]] = {}
        for lot in open_lots:
            by_entrance.setdefault(entrances[lot["id"]]["name"], []).append(lot)
        for group in by_entrance.values():
            e = entrances[group[0]["id"]]
            mins = self.router.estimate_many("walk", (e["lat"], e["lng"]), [(x["lat"], x["lng"]) for x in group],
                                             accessible)
            walk_mins.update({x["id"]: m for x, m in zip(group, mins)})
        for lot, drive_min in zip(open_lots, drive_mins):
            arrival = arrive_at or (now + timedelta(minutes=drive_min))
            check = check_permit(lot["id"], permit, arrival, events)
            if not check.valid:
                excluded.append({"lot_id": lot["id"], "name": lot["name"], "reason": check.reason})
                continue
            if accessible and lot["accessible_spaces"] == 0:
                excluded.append({"lot_id": lot["id"], "name": lot["name"], "reason": "No accessible spaces"})
                continue
            candidates.append((lot, drive_min, arrival, check, entrances[lot["id"]], walk_mins[lot["id"]]))

        live_frac = {lot["id"]: self.live.fraction(lot["id"]) for lot in LOTS}
        capacity = {lid: s.capacity for lid, s in self.live.lots.items()}
        unavailable = set()
        for lot, _, arrival, *_ in candidates:
            snap = self.live.snapshot(lot["id"], now)
            if snap["reported_full"] and (arrival - now) <= timedelta(minutes=REPORT_WINDOW_MIN):
                unavailable.add(lot["id"])
        preds = self.predictor.predict_many([(c[0]["id"], c[2]) for c in candidates], now, live_frac, capacity,
                                            unavailable, self._recent_fractions(now))

        ranked = []
        for (lot, drive_min, arrival, check, entrance, walk_min), pred in zip(candidates, preds):
            search_min = pred.fill_probability * MAX_SEARCH_MIN
            score = drive_min + walk_min + search_min + (PAY_PENALTY_MIN if check.requires_payment and permit != "none" else 0)
            if pred.fill_probability > 0.85:
                score += 30  # effectively last resort
            ranked.append({
                "lot_id": lot["id"],
                "name": lot["name"],
                "lat": lot["lat"],
                "lng": lot["lng"],
                "drive_minutes": round(drive_min, 1),
                "walk_minutes": round(walk_min, 1),
                "total_minutes": round(drive_min + walk_min + search_min, 1),
                "arrival_time": arrival.isoformat(timespec="minutes"),
                "predicted_free": pred.predicted_free,
                "fill_probability": round(pred.fill_probability, 3),
                "chance_of_space": round(1 - pred.fill_probability, 3),
                "current": self.live.snapshot(lot["id"], now),
                "permit": check.to_dict(),
                "entrance": entrance,
                "score": round(score, 2),
            })
        ranked.sort(key=lambda r: r["score"])
        for i, r in enumerate(ranked):
            r["rank"] = i + 1
            r["explanation"] = self._explain(r, ranked[0] if i else None)

        return {
            "building": {"id": building["id"], "name": building["name"], "code": building["code"]},
            "permit": permit,
            "accessible": accessible,
            "generated_at": now.isoformat(timespec="seconds"),
            "prediction_method": self.predictor.method,
            "prediction_label": self.predictor.label,
            "routing": "osm" if self.router.network is not None else "estimate",
            "recommendations": ranked[:limit],
            "excluded": excluded,
        }

    @staticmethod
    def _explain(r: dict[str, Any], best: dict[str, Any] | None) -> str:
        chance = int(round(r["chance_of_space"] * 100))
        base = f"{chance}% chance of a space when you arrive, {r['walk_minutes']:.0f} min walk"
        if r["permit"]["requires_payment"]:
            base += f", pay ${r['permit']['hourly_rate']:.2f}/hr"
        if best is None:
            return "Best overall: " + base
        diff = r["total_minutes"] - best["total_minutes"]
        return base + (f" (+{diff:.0f} min vs. best)" if diff >= 1 else "")

    def alternatives(self, lot_id: str, permit: str, building_id: str | None = None,
                     accessible: bool = False) -> dict[str, Any]:
        """FR-11: when a lot is full, suggest the best nearby valid lots."""
        lot = self._require_lot(lot_id)
        if building_id is None:
            building_id = min(BUILDINGS, key=lambda b: haversine_m(lot["lat"], lot["lng"], b["lat"], b["lng"]))["id"]
        result = self.recommend(permit, (lot["lat"], lot["lng"]), building_id, accessible,
                                exclude={lot_id}, limit=3)
        result["instead_of"] = {"lot_id": lot_id, "name": lot["name"]}
        return result

    # ======================================================================
    # Buildings, search, POIs (FR-3, FR-20, FR-22)
    # ======================================================================
    def search(self, q: str, limit: int = 8) -> list[dict[str, Any]]:
        q = q.strip()
        if not q:
            return []
        ql = q.lower()
        room = None
        m = re.fullmatch(r"([A-Za-z]+)\s*-?\s*([A-Za-z]?\d+[A-Za-z]?)", q)
        results: list[tuple[float, dict[str, Any]]] = []
        for b in BUILDINGS:
            names = [b["name"].lower(), b["code"].lower(), *[a.lower() for a in b["aliases"]]]
            score = 0.0
            if m and m.group(1).lower() == b["code"].lower():
                score, room = 100.0, m.group(2).upper()
            elif ql == b["code"].lower():
                score = 98.0
            elif any(n.startswith(ql) for n in names):
                score = 90.0
            elif any(ql in n for n in names):
                score = 80.0
            else:
                ratio = max(difflib.SequenceMatcher(None, ql, n).ratio() for n in names)
                word_ratio = max((difflib.SequenceMatcher(None, ql, w).ratio()
                                  for n in names for w in n.split()), default=0)
                best = max(ratio, word_ratio)
                if best >= 0.72:
                    score = best * 70
            if score:
                results.append((score, {"type": "building", "id": b["id"], "name": b["name"], "code": b["code"],
                                        "lat": b["lat"], "lng": b["lng"],
                                        "room": room if score == 100.0 else None}))
        for p in POIS:
            pn = p["name"].lower()
            if ql in pn or difflib.SequenceMatcher(None, ql, pn).ratio() >= 0.75:
                results.append((60.0, {"type": "poi", **p}))
        results.sort(key=lambda x: -x[0])
        return [r for _, r in results[:limit]]

    @staticmethod
    def buildings() -> list[dict[str, Any]]:
        return BUILDINGS

    @staticmethod
    def pois(category: str | None = None) -> list[dict[str, Any]]:
        if category and category not in POI_CATEGORIES:
            raise ServiceError(f"Unknown category. Choose one of: {', '.join(POI_CATEGORIES)}")
        return [p for p in POIS if not category or p["category"] == category]

    # ======================================================================
    # Directions (FR-8, FR-9, FR-21, FR-23, FR-27)
    # ======================================================================
    def directions(self, mode: str, origin: tuple[float, float], dest_type: str, dest_id: str | None,
                   accessible: bool = False, user_id: str | None = None,
                   dest_point: tuple[float, float] | None = None, dest_name: str | None = None) -> dict[str, Any]:
        if mode not in ("drive", "walk"):
            raise ServiceError("mode must be 'drive' or 'walk'")
        entrance = None
        if dest_type == "lot":
            lot = self._require_lot(dest_id or "")
            dest, name = (lot["lat"], lot["lng"]), lot["name"]
        elif dest_type == "building":
            if dest_id not in BUILDINGS_BY_ID:
                raise ServiceError("Building not found", 404)
            entrance = best_entrance(dest_id, origin, accessible)
            b = BUILDINGS_BY_ID[dest_id]
            dest, name = (entrance["lat"], entrance["lng"]), f"{b['name']} - {entrance['name']}"
        elif dest_type == "saved_parking":
            saved = self.get_saved_parking(user_id or "")
            if not saved:
                raise ServiceError("No saved parking location", 404)
            dest, name = (saved["lat"], saved["lng"]), "your car"
        elif dest_type == "point" and dest_point:
            dest, name = dest_point, (dest_name or "your destination")[:80]
        else:
            raise ServiceError("Unknown destination type")
        route = self.router.route(mode, origin, dest, accessible, name).to_dict()
        route["entrance"] = entrance
        # what the app needs to re-route from a new GPS position and to detect arrival (FR-8, FR-9)
        route["destination"] = {"type": dest_type, "id": dest_id, "lat": dest[0], "lng": dest[1], "name": name}
        route["accessible"] = accessible
        route["eta"] = (self.clock.now() + timedelta(minutes=route["duration_min"])).isoformat(timespec="minutes")
        return route

    # ======================================================================
    # Class schedule, leave-by, day planning (FR-2, FR-24, FR-25)
    # ======================================================================
    def classes(self, user_id: str) -> list[dict[str, Any]]:
        rows = self.db.query('SELECT * FROM classes WHERE user_id = ? ORDER BY start', (user_id,))
        for r in rows:
            b = BUILDINGS_BY_ID.get(r["building_id"])
            r["building_name"] = b["name"] if b else r["building_id"]
            r["building_code"] = b["code"] if b else ""
        return rows

    def add_class(self, user_id: str, c: dict[str, Any]) -> dict[str, Any]:
        if c.get("building_id") not in BUILDINGS_BY_ID:
            raise ServiceError("Unknown building")
        days = (c.get("days") or "").upper()
        if not days or any(ch not in DAY_LETTERS for ch in days):
            raise ServiceError("days must use letters M T W R F S U, e.g. 'MWF' or 'TR'")
        for key in ("start", "end"):
            if not HM_RE.match(c.get(key) or ""):
                raise ServiceError(f"{key} must be a 24-hour time as HH:MM, e.g. 09:30 or 14:00")
        if c["start"] >= c["end"]:
            raise ServiceError("Class must end after it starts")
        cur = self.db.execute(
            'INSERT INTO classes (user_id, course, title, building_id, room, days, start, "end") VALUES (?,?,?,?,?,?,?,?)',
            (user_id, c.get("course") or "Class", c.get("title"), c["building_id"], c.get("room"), days,
             c["start"], c["end"]),
        )
        return next(x for x in self.classes(user_id) if x["id"] == cur.lastrowid)

    def delete_class(self, user_id: str, class_id: int) -> None:
        cur = self.db.execute("DELETE FROM classes WHERE id = ? AND user_id = ?", (class_id, user_id))
        if cur.rowcount == 0:
            raise ServiceError("Class not found", 404)

    def import_ics(self, user_id: str, ics_text: str) -> list[dict[str, Any]]:
        """TR-6: import weekly recurring events from an .ics calendar file.
        LOCATION must start with a building code, e.g. 'GAB 310'."""
        ics_text = re.sub(r"\r?\n[ \t]", "", ics_text).replace("\r\n", "\n")  # unfold long lines (RFC 5545)
        if "BEGIN:VEVENT" not in ics_text:
            raise ServiceError("That doesn't look like a calendar (.ics) file")
        added = []
        for block in re.findall(r"BEGIN:VEVENT(.*?)END:VEVENT", ics_text, flags=re.S):
            def field(name: str) -> str | None:
                mm = re.search(rf"^{name}[^:\n]*:(.*)$", block, flags=re.M)
                return mm.group(1).strip() if mm else None

            start, end, loc = field("DTSTART"), field("DTEND"), field("LOCATION") or ""
            rrule = field("RRULE") or ""
            if not (start and end) or "T" not in start or "T" not in end:
                continue  # all-day events (VALUE=DATE) aren't classes
            start, end = self._ics_local(start), self._ics_local(end)
            code = loc.split()[0].upper() if loc else ""
            building = next((b for b in BUILDINGS if b["code"] == code), None)
            if not building:
                continue
            byday = re.search(r"BYDAY=([A-Z0-9,+-]+)", rrule)
            ics_days = {"MO": "M", "TU": "T", "WE": "W", "TH": "R", "FR": "F", "SA": "S", "SU": "U"}
            if byday:
                days = "".join(ics_days[d[-2:]] for d in byday.group(1).split(",") if d[-2:] in ics_days)
            else:
                days = "MTWRFSU"[datetime.strptime(start[:8], "%Y%m%d").weekday()]
            t0 = start.split("T")[1] if "T" in start else "0000"
            t1 = end.split("T")[1] if "T" in end else "0000"
            summary = field("SUMMARY") or "Class"
            sm = re.match(r"^([A-Za-z]{2,5}\s?\d{4})\s+(.+)$", summary)
            course, title = (sm.group(1).upper(), sm.group(2)) if sm else (summary, None)
            start_hm, end_hm = f"{t0[:2]}:{t0[2:4]}", f"{t1[:2]}:{t1[2:4]}"
            if self.db.one("SELECT id FROM classes WHERE user_id=? AND course=? AND days=? AND start=?",
                           (user_id, course, days, start_hm)):
                continue  # already imported
            try:
                added.append(self.add_class(user_id, {
                    "course": course, "title": title, "building_id": building["id"],
                    "room": " ".join(loc.split()[1:]) or None, "days": days,
                    "start": start_hm, "end": end_hm,
                }))
            except ServiceError:
                continue  # e.g. a class that runs past midnight: skip it, keep importing the rest
        return added

    @staticmethod
    def _ics_local(value: str) -> str:
        """'20260824T180000Z' (UTC, as Canvas and Outlook export) -> '20260824T130000' campus time.
        Times without a Z are already local (floating or TZID=America/Chicago)."""
        value = value.strip()
        if not value.endswith("Z"):
            return value
        try:
            utc = datetime.strptime(value, "%Y%m%dT%H%M%SZ").replace(tzinfo=timezone.utc)
        except ValueError:
            return value[:-1]
        return utc.astimezone(CAMPUS_TZ).strftime("%Y%m%dT%H%M%S")

    @staticmethod
    def sample_ics() -> str:
        """A small weekly calendar in the format UNT's calendar export uses, for trying the import."""
        events = [
            ("CSCE 3444 Software Engineering", "DP B190", "MO,WE", "20260824T130000", "20260824T142000"),
            ("EENG 2710 Digital Logic", "ENV 130", "TU,TH", "20260825T093000", "20260825T105000"),
            ("CSCE 2100 Discrete Structures", "GAB 105", "MO,WE,FR", "20260824T100000", "20260824T105000"),
        ]
        lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//UNT Parking demo//EN"]
        for i, (summary, loc, days, start, end) in enumerate(events):
            lines += ["BEGIN:VEVENT", f"UID:demo-{i}@unt-parking", f"SUMMARY:{summary}", f"LOCATION:{loc}",
                      f"DTSTART;TZID=America/Chicago:{start}", f"DTEND;TZID=America/Chicago:{end}",
                      f"RRULE:FREQ=WEEKLY;BYDAY={days};UNTIL=20261211T235900Z", "END:VEVENT"]
        lines.append("END:VCALENDAR")
        return "\r\n".join(lines) + "\r\n"

    def _occurrences(self, user_id: str, day: date) -> list[dict[str, Any]]:
        out = []
        for c in self.classes(user_id):
            if day.weekday() in {DAY_LETTERS[ch] for ch in c["days"] if ch in DAY_LETTERS}:
                if not (HM_RE.match(c["start"] or "") and HM_RE.match(c["end"] or "")):
                    continue  # a class saved with an impossible time by an older version: ignore it
                sh, sm = _hm(c["start"])
                eh, em = _hm(c["end"])
                out.append({**c, "start_dt": datetime(day.year, day.month, day.day, sh, sm),
                            "end_dt": datetime(day.year, day.month, day.day, eh, em)})
        return sorted(out, key=lambda x: x["start_dt"])

    def next_class(self, user_id: str, now: datetime | None = None) -> dict[str, Any] | None:
        now = now or self.clock.now()
        for offset in range(8):
            for occ in self._occurrences(user_id, (now + timedelta(days=offset)).date()):
                if occ["start_dt"] > now:
                    return occ
        return None

    def leave_by(self, user_id: str, origin: tuple[float, float] | None = None) -> dict[str, Any] | None:
        user = self.get_user(user_id)
        nxt = self.next_class(user_id)
        if not nxt:
            return None
        if origin is None:
            if user["home_lat"] is None:
                raise ServiceError("Set a home location or send your current location")
            origin = (user["home_lat"], user["home_lng"])
        accessible = bool(user["accessible_routing"])
        target_arrival = nxt["start_dt"] - timedelta(minutes=15)
        rec = self.recommend(user["permit"], origin, nxt["building_id"], accessible, arrive_at=target_arrival,
                             limit=3)
        if not rec["recommendations"]:
            return {"class": self._class_out(nxt), "lot": None, "message": "No valid parking found for your pass"}
        best = rec["recommendations"][0]
        search = best["fill_probability"] * MAX_SEARCH_MIN
        leave = nxt["start_dt"] - timedelta(minutes=ARRIVAL_BUFFER_MIN + best["walk_minutes"] + search
                                           + best["drive_minutes"])
        return {
            "class": self._class_out(nxt),
            "lot": best,
            "leave_by": leave.replace(second=0).isoformat(timespec="minutes"),
            "minutes_until_leave": round((leave - self.clock.now()).total_seconds() / 60),
            "breakdown": {"drive": best["drive_minutes"], "walk": best["walk_minutes"],
                          "parking_search": round(search, 1), "buffer": ARRIVAL_BUFFER_MIN},
        }

    @staticmethod
    def _class_out(occ: dict[str, Any]) -> dict[str, Any]:
        return {k: (v.isoformat(timespec="minutes") if isinstance(v, datetime) else v) for k, v in occ.items()}

    def day_plan(self, user_id: str, day: date | None = None) -> dict[str, Any]:
        day = day or self.clock.now().date()
        user = self.get_user(user_id)
        accessible = bool(user["accessible_routing"])
        occ = self._occurrences(user_id, day)
        gaps = []
        for a, b in zip(occ, occ[1:]):
            gap = (b["start_dt"] - a["end_dt"]).total_seconds() / 60
            if a["building_id"] == b["building_id"]:
                walk = 1.0
            else:
                ea = best_entrance(a["building_id"], (BUILDINGS_BY_ID[b["building_id"]]["lat"],
                                                      BUILDINGS_BY_ID[b["building_id"]]["lng"]), accessible)
                eb = best_entrance(b["building_id"], (ea["lat"], ea["lng"]), accessible)
                walk = self.router.estimate_minutes("walk", (ea["lat"], ea["lng"]), (eb["lat"], eb["lng"]),
                                                    accessible)
            if walk <= gap - 3:
                status, msg = "ok", f"{walk:.0f} min walk, {gap:.0f} min between classes"
            elif walk <= gap:
                status, msg = "tight", f"Tight: {walk:.0f} min walk with only {gap:.0f} min between classes"
            else:
                status = "too_short"
                msg = f"Not enough time: {walk:.0f} min walk but only {gap:.0f} min between classes"
                if walk > 25:
                    msg += ". Consider driving or the campus bus"
            gaps.append({"from": a["course"], "to": b["course"], "from_building": a["building_id"],
                         "to_building": b["building_id"], "gap_minutes": round(gap),
                         "walk_minutes": round(walk, 1), "status": status, "message": msg})
        return {"date": day.isoformat(), "classes": [self._class_out(o) for o in occ], "transitions": gaps}

    # ======================================================================
    # Saved parking and favorites (FR-27, FR-28)
    # ======================================================================
    def save_parking(self, user_id: str, lat: float, lng: float, lot_id: str | None = None,
                     level: str | None = None, row: str | None = None, note: str | None = None) -> dict[str, Any]:
        if lot_id is None:
            nearest = min(LOTS, key=lambda lot: haversine_m(lat, lng, lot["lat"], lot["lng"]))
            if haversine_m(lat, lng, nearest["lat"], nearest["lng"]) < 250:
                lot_id = nearest["id"]
        elif lot_id not in LOTS_BY_ID:
            raise ServiceError("Parking lot not found", 404)
        self.db.execute(
            "INSERT OR REPLACE INTO saved_parking VALUES (?,?,?,?,?,?,?,?)",
            (user_id, lot_id, lat, lng, level, row, note, self.clock.now().isoformat(timespec="seconds")),
        )
        return self.get_saved_parking(user_id)  # type: ignore[return-value]

    def get_saved_parking(self, user_id: str) -> dict[str, Any] | None:
        row = self.db.one("SELECT * FROM saved_parking WHERE user_id = ?", (user_id,))
        if row and row["lot_id"]:
            row["lot_name"] = LOTS_BY_ID[row["lot_id"]]["name"]
        return row

    def clear_saved_parking(self, user_id: str) -> None:
        self.db.execute("DELETE FROM saved_parking WHERE user_id = ?", (user_id,))

    def favorites(self, user_id: str) -> dict[str, list[str]]:
        rows = self.db.query("SELECT kind, item_id FROM favorites WHERE user_id = ?", (user_id,))
        return {"lots": [r["item_id"] for r in rows if r["kind"] == "lot"],
                "buildings": [r["item_id"] for r in rows if r["kind"] == "building"]}

    def set_favorite(self, user_id: str, kind: str, item_id: str, on: bool) -> dict[str, list[str]]:
        if kind == "lot":
            self._require_lot(item_id)
        elif kind == "building":
            if item_id not in BUILDINGS_BY_ID:
                raise ServiceError("Building not found", 404)
        else:
            raise ServiceError("kind must be 'lot' or 'building'")
        if on:
            self.db.execute("INSERT OR IGNORE INTO favorites VALUES (?,?,?)", (user_id, kind, item_id))
        else:
            self.db.execute("DELETE FROM favorites WHERE user_id=? AND kind=? AND item_id=?", (user_id, kind, item_id))
        return self.favorites(user_id)

    # ======================================================================
    # Student reports (FR-13, TR-25, TR-26)
    # ======================================================================
    def submit_report(self, user_id: str, lot_id: str, kind: str, lat: float | None, lng: float | None,
                      skip_location_check: bool = False) -> dict[str, Any]:
        lot = self._require_lot(lot_id)
        if kind not in ("full", "leaving"):
            raise ServiceError("kind must be 'full' or 'leaving'")
        user = self.get_user(user_id)
        now = self.clock.now()
        allow_skip = skip_location_check and self.settings.demo_mode

        def reject(reason: str) -> dict[str, Any]:
            self.db.execute(
                "INSERT INTO reports (user_id, lot_id, kind, created_at, weight, accepted, reason) VALUES (?,?,?,?,?,?,?)",
                (user_id, lot_id, kind, now.isoformat(timespec="seconds"), 0, 0, reason))
            return {"accepted": False, "reason": reason}

        if not allow_skip:
            if lat is None or lng is None:
                return reject("Location is required to report")
            if haversine_m(lat, lng, lot["lat"], lot["lng"]) > REPORT_RADIUS_M:
                return reject("You need to be at the lot to report on it")
        window = (now - timedelta(minutes=10)).isoformat(timespec="seconds")
        if self.db.one("SELECT id FROM reports WHERE user_id=? AND lot_id=? AND accepted=1 AND created_at>=?",
                       (user_id, lot_id, window)):
            return reject("You already reported this lot in the last 10 minutes")
        hour_ago = (now - timedelta(hours=1)).isoformat(timespec="seconds")
        count = self.db.one("SELECT COUNT(*) AS n FROM reports WHERE user_id=? AND created_at>=?",
                            (user_id, hour_ago))["n"]  # type: ignore[index]
        if count >= 10:
            return reject("Too many reports in the last hour")

        weight = float(user["reliability"])
        self.db.execute(
            "INSERT INTO reports (user_id, lot_id, kind, created_at, weight, accepted, reason) VALUES (?,?,?,?,?,?,?)",
            (user_id, lot_id, kind, now.isoformat(timespec="seconds"), weight, 1, None))

        frac = self.live.fraction(lot_id)
        agrees = (frac >= 0.85) if kind == "full" else (frac > 0.05)
        new_rel = min(1.0, weight + 0.05) if agrees else max(0.1, weight - 0.1)
        self.db.execute("UPDATE users SET reliability=? WHERE id=?", (new_rel, user_id))

        result: dict[str, Any] = {"accepted": True, "weight": round(weight, 2)}
        if kind == "leaving":
            self.live.ingest_event(lot_id, "exit", 1, now)
            result["effect"] = "One space added to the estimate"
        else:
            since = (now - timedelta(minutes=REPORT_WINDOW_MIN)).isoformat(timespec="seconds")
            rows = self.db.query(
                "SELECT user_id, MAX(weight) AS w FROM reports WHERE lot_id=? AND kind='full' AND accepted=1"
                " AND created_at>=? GROUP BY user_id", (lot_id, since))
            total = sum(r["w"] for r in rows)
            result["full_reports_weight"] = round(total, 2)
            if total >= REPORT_FULL_WEIGHT:
                self.live.mark_reported_full(lot_id, now + timedelta(minutes=REPORT_WINDOW_MIN))
                result["effect"] = f"{lot['name']} marked full by student reports"
            else:
                result["effect"] = "Report recorded; more reports needed to mark the lot full"
        return result

    def recent_reports(self, limit: int = 30) -> list[dict[str, Any]]:
        """FR-14: lets parking staff see student reports, including the ones the spam checks rejected."""
        rows = self.db.query(
            "SELECT r.*, u.name AS user_name FROM reports r LEFT JOIN users u ON u.id = r.user_id"
            " ORDER BY r.id DESC LIMIT ?", (limit,))
        for r in rows:
            r["accepted"] = bool(r["accepted"])
            r["lot_name"] = LOTS_BY_ID[r["lot_id"]]["name"] if r["lot_id"] in LOTS_BY_ID else r["lot_id"]
        return rows

    # ======================================================================
    # Notifications (FR-10, FR-11, FR-24, TR-40 .. TR-43)
    # ======================================================================
    def notify(self, user_id: str, kind: str, title: str, body: str, dedupe_key: str,
               data: dict[str, Any] | None = None, dedupe_minutes: int = 30) -> bool:
        now = self.clock.now()
        since = (now - timedelta(minutes=dedupe_minutes)).isoformat(timespec="seconds")
        if self.db.one("SELECT id FROM notifications WHERE user_id=? AND dedupe_key=? AND created_at>=?",
                       (user_id, dedupe_key, since)):
            return False
        self.db.execute(
            "INSERT INTO notifications (user_id, kind, title, body, created_at, dedupe_key, data) VALUES (?,?,?,?,?,?,?)",
            (user_id, kind, title, body, now.isoformat(timespec="seconds"), dedupe_key, json.dumps(data or {})))
        return True

    def notifications(self, user_id: str, unread_only: bool = False, limit: int = 50) -> list[dict[str, Any]]:
        sql = "SELECT * FROM notifications WHERE user_id=?" + (" AND read=0" if unread_only else "")
        rows = self.db.query(sql + " ORDER BY id DESC LIMIT ?", (user_id, limit))
        for r in rows:
            r["data"] = json.loads(r["data"] or "{}")
            r["read"] = bool(r["read"])
        return rows

    def mark_read(self, user_id: str, ids: list[int] | None = None) -> None:
        if ids:
            marks = ",".join("?" * len(ids))
            self.db.execute(f"UPDATE notifications SET read=1 WHERE user_id=? AND id IN ({marks})", (user_id, *ids))
        else:
            self.db.execute("UPDATE notifications SET read=1 WHERE user_id=?", (user_id,))

    def check_alerts(self) -> int:
        now = self.clock.now()
        sent = 0
        closed = self.closed_lots(now)
        users = {u["id"]: u for u in self.db.query("SELECT * FROM users")}
        favs = self.db.query("SELECT user_id, item_id FROM favorites WHERE kind='lot'")
        for fav in favs:
            user = users.get(fav["user_id"])
            if not user or _in_quiet_hours(user, now):
                continue
            snap = self.live.snapshot(fav["item_id"], now, closed.get(fav["item_id"]))
            lot_name = LOTS_BY_ID[fav["item_id"]]["name"]
            if snap["status"] == "full" and user["notify_full"]:
                alt_text = ""
                alt_id = None
                try:
                    alts = self.alternatives(fav["item_id"], user["permit"])
                    if alts["recommendations"]:
                        a = alts["recommendations"][0]
                        alt_id = a["lot_id"]
                        alt_text = f" Try {a['name']} (about {a['predicted_free']} spaces)."
                except ServiceError:
                    pass
                if self.notify(user["id"], "lot_full", f"{lot_name} is full",
                               f"{lot_name} is full.{alt_text}", f"full:{fav['item_id']}",
                               {"lot_id": fav["item_id"], "alternative_lot_id": alt_id}):
                    sent += 1
            elif snap["status"] == "nearly_full" and user["notify_near_full"]:
                pct = int(round(snap["fraction"] * 100))
                if self.notify(user["id"], "lot_near_full", f"{lot_name} is {pct}% full",
                               f"About {snap['free']} spaces left at {lot_name}.", f"near:{fav['item_id']}",
                               {"lot_id": fav["item_id"]}):
                    sent += 1

        for user in users.values():
            if not user["notify_leave_by"] or user["home_lat"] is None or _in_quiet_hours(user, now):
                continue
            nxt = self.next_class(user["id"], now)
            if not nxt or nxt["start_dt"] - now > timedelta(hours=3):
                continue
            try:
                plan = self.leave_by(user["id"])
            except ServiceError:
                continue
            if plan and plan.get("lot") and 0 <= plan["minutes_until_leave"] <= 15:
                key = f"leave:{nxt['id']}:{nxt['start_dt'].date().isoformat()}"
                body = (f"Leave by {plan['leave_by'][11:16]} for {nxt['course']} at {nxt['start'][:5]}. "
                        f"Park at {plan['lot']['name']}.")
                if self.notify(user["id"], "leave_by", f"Time to leave for {nxt['course']}", body, key,
                               {"lot_id": plan["lot"]["lot_id"], "building_id": nxt["building_id"]},
                               dedupe_minutes=24 * 60):
                    sent += 1
        return sent

    # ======================================================================
    # Admin (FR-14, FR-19, TR-36 .. TR-38)
    # ======================================================================
    def _audit(self, admin_id: str, action: str, details: dict[str, Any]) -> None:
        self.db.execute("INSERT INTO audit_log (admin_id, action, details, created_at) VALUES (?,?,?,?)",
                        (admin_id, action, json.dumps(details), self.clock.now().isoformat(timespec="seconds")))

    def admin_update_lot(self, admin_id: str, lot_id: str, capacity: int | None, note: str | None) -> dict[str, Any]:
        self._require_lot(lot_id)
        if capacity is not None and not (0 < capacity <= 5000):
            raise ServiceError("Capacity must be between 1 and 5000")
        existing = self.db.one("SELECT * FROM lot_overrides WHERE lot_id=?", (lot_id,)) or {}
        new_cap = capacity if capacity is not None else existing.get("capacity")
        new_note = note if note is not None else existing.get("note")
        self.db.execute("INSERT OR REPLACE INTO lot_overrides VALUES (?,?,?)", (lot_id, new_cap, new_note))
        if capacity is not None:
            self.live.set_capacity(lot_id, capacity)
        self._audit(admin_id, "update_lot", {"lot_id": lot_id, "capacity": capacity, "note": note})
        return next(lot for lot in self.lots_view() if lot["id"] == lot_id)

    def admin_create_event(self, admin_id: str, e: dict[str, Any]) -> dict[str, Any]:
        if e.get("effect") not in ("closed", "reserved"):
            raise ServiceError("effect must be 'closed' or 'reserved'")
        lot_ids = e.get("lot_ids") or []
        if not lot_ids or any(lid not in LOTS_BY_ID for lid in lot_ids):
            raise ServiceError("lot_ids must list valid lots")
        try:
            start, end = datetime.fromisoformat(e["start"]), datetime.fromisoformat(e["end"])
        except (KeyError, ValueError) as exc:
            raise ServiceError("start and end must be ISO date-times") from exc
        if end <= start:
            raise ServiceError("end must be after start")
        event_id = e.get("id") or f"evt_{int(self.clock.now().timestamp())}_{len(self.events())}"
        self.db.execute(
            'INSERT INTO events (id, type, title, start, "end", lot_ids, effect, created_by) VALUES (?,?,?,?,?,?,?,?)',
            (event_id, e.get("type", "closure"), e.get("title") or "Lot restriction",
             start.isoformat(timespec="minutes"), end.isoformat(timespec="minutes"), json.dumps(lot_ids),
             e["effect"], admin_id))
        self._audit(admin_id, "create_event", {"id": event_id, **{k: e.get(k) for k in ("title", "effect", "lot_ids")}})
        return next(x for x in self.events() if x["id"] == event_id)

    def admin_delete_event(self, admin_id: str, event_id: str) -> None:
        cur = self.db.execute("DELETE FROM events WHERE id=?", (event_id,))
        if cur.rowcount == 0:
            raise ServiceError("Event not found", 404)
        self._audit(admin_id, "delete_event", {"id": event_id})

    def audit_log(self, limit: int = 100) -> list[dict[str, Any]]:
        rows = self.db.query("SELECT * FROM audit_log ORDER BY id DESC LIMIT ?", (limit,))
        for r in rows:
            r["details"] = json.loads(r["details"])
        return rows

    # ======================================================================
    # Demo controls (TR-66, TR-67)
    # ======================================================================
    def demo_set_clock(self, when: datetime | None, speed: float | None) -> dict[str, Any]:
        self.clock.set(when, speed)
        if when is not None:
            self.live.snap(self.clock.now(), set(self.closed_lots(self.clock.now())))
        return self.clock_info()

    def demo_lot(self, lot_id: str, mode: str, minutes: int = 60) -> dict[str, Any]:
        self._require_lot(lot_id)
        if mode not in ("full", "empty", "normal"):
            raise ServiceError("mode must be full, empty or normal")
        self.live.demo_override(lot_id, mode, self.clock.now(), minutes)
        return self.availability(lot_id)

    def demo_game_day(self, admin_id: str, hours: int = 6) -> dict[str, Any]:
        now = self.clock.now()
        return self.admin_create_event(admin_id, {
            "type": "game_day", "title": "Mean Green Football (demo)", "effect": "reserved",
            "lot_ids": ["coliseum_lot", "stadium_lot", "union_circle_garage"],
            "start": now.isoformat(timespec="minutes"),
            "end": (now + timedelta(hours=hours)).isoformat(timespec="minutes"),
        })

    def demo_simulated_reports(self, lot_id: str, kind: str = "full", count: int = 3,
                               include_spam: bool = True) -> list[dict[str, Any]]:
        """TR-61: background users submit reports; optional spam to show the controls working."""
        self._require_lot(lot_id)
        results = []
        for i in range(1, count + 1):
            uid = f"u_sim{i:02d}"
            results.append({"user": uid, **self.submit_report(uid, lot_id, kind, None, None,
                                                                skip_location_check=True)})
        if include_spam:
            results.append({"user": "u_sim01 (duplicate)",
                            **self.submit_report("u_sim01", lot_id, kind, None, None, skip_location_check=True)})
            results.append({"user": "u_sim20 (far away)",
                            **self.submit_report("u_sim20", lot_id, kind, 33.30, -97.00)})
        return results

    def demo_reset(self) -> None:
        self.db.reset_and_seed(self.settings.data_dir)
        self.clock.set(demo_start_time(self.settings.demo_start), 1.0)
        self.live = LiveParking(self.clock.now())
        self.live.snap(self.clock.now(), set(self.closed_lots(self.clock.now())))

    def clock_info(self) -> dict[str, Any]:
        return {"now": self.clock.now().isoformat(timespec="seconds"), "speed": self.clock.speed}

    # ======================================================================
    # Background tick
    # ======================================================================
    def tick(self) -> dict[str, Any]:
        with self._tick_lock:
            now = self.clock.now()
            generated = []
            if self.settings.data_source == "simulated":
                generated = self.live.simulate_tick(now, set(self.closed_lots(now)))
            sent = 0
            if self._last_alert_check is None or now - self._last_alert_check >= timedelta(minutes=1) \
                    or now < self._last_alert_check:
                sent = self.check_alerts()
                self._last_alert_check = now
            return {"events": len(generated), "notifications": sent}

    def bundle(self, permit: str | None = None) -> dict[str, Any]:
        """FR-29: everything the app caches for offline use."""
        return {
            "generated_at": self.clock.now().isoformat(timespec="seconds"),
            "demo_mode": self.settings.demo_mode,
            "permit_types": PERMIT_TYPES,
            "buildings": BUILDINGS,
            "pois": POIS,
            "poi_categories": POI_CATEGORIES,
            "lots": self.lots_view(permit),
            "events": self.upcoming_events(),
        }


def model_metrics(path: Path) -> dict[str, Any] | None:
    return json.loads(path.read_text()) if path.exists() else None
