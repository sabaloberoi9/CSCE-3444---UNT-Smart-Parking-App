"""Live parking counts (FR-5, FR-12, TR-23 .. TR-26, TR-60).

Counts change only through ingest_event() - the same path a real gate counter or
camera feed would use later (TR-68). In demo mode, the built-in simulated feed
generates enter/exit events that move each lot toward its expected occupancy. Like the
history the prediction model is trained on (simulation/generate.py), each lot also carries a slowly
drifting "busier / quieter than usual today" deviation (an AR(1) process), so live data behaves like
the training data (TR-60).
"""

from __future__ import annotations

import math
import threading
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

import numpy as np

from app.campus import LOTS, LOTS_BY_ID
from simulation.patterns import base_fraction


@dataclass
class DemoOverride:
    mode: str  # "full" | "empty"
    until: datetime


@dataclass
class LotState:
    occupied: float
    capacity: int
    updated_at: datetime
    history: list[tuple[datetime, float]] = field(default_factory=list)  # (time, fraction), about 1 per minute
    reported_full_until: datetime | None = None
    dev: float = 0.0  # today's deviation from the usual occupancy fraction (AR(1), same as the history)


# AR(1) deviation used by simulation/generate.py: phi = 0.93 per 15 minutes, innovation sd 0.012
AR_PHI_15 = 0.93
AR_SD_15 = 0.012
AR_STATIONARY_SD = AR_SD_15 / math.sqrt(1 - AR_PHI_15 ** 2)
HISTORY_MINUTES = 90
DEMO_FULL_FLOOR = 0.99  # share of capacity a demo-filled lot never drops below ("Full" starts at 98%)


class LiveParking:
    def __init__(self, now: datetime, seed: int = 3444) -> None:
        self._lock = threading.RLock()
        self.rng = np.random.default_rng(seed)
        self.overrides: dict[str, DemoOverride] = {}
        self.lots: dict[str, LotState] = {}
        self.last_tick: datetime = now
        for lot in LOTS:
            dev = float(self.rng.normal(0, AR_STATIONARY_SD))
            frac = base_fraction(lot["kind"], lot["attractiveness"], now, lot["event_zone"]) + dev
            self.lots[lot["id"]] = LotState(occupied=float(np.clip(frac, 0, 1)) * lot["capacity"],
                                            capacity=lot["capacity"], updated_at=now, dev=dev)

    # -- ingestion (same interface for simulated and real feeds) -----------
    def ingest_event(self, lot_id: str, kind: str, count: int, at: datetime) -> None:
        if lot_id not in self.lots:
            raise KeyError(lot_id)
        if kind not in ("enter", "exit"):
            raise ValueError("kind must be 'enter' or 'exit'")
        with self._lock:
            s = self.lots[lot_id]
            delta = count if kind == "enter" else -count
            s.occupied = float(min(s.capacity, max(0, s.occupied + delta)))
            s.updated_at = at

    def set_capacity(self, lot_id: str, capacity: int) -> None:
        with self._lock:
            s = self.lots[lot_id]
            s.capacity = capacity
            s.occupied = min(s.occupied, capacity)

    def mark_reported_full(self, lot_id: str, until: datetime) -> None:
        with self._lock:
            self.lots[lot_id].reported_full_until = until

    # -- simulated feed ----------------------------------------------------
    def simulate_tick(self, now: datetime, closed_lots: set[str]) -> list[dict[str, Any]]:
        """Generate enter/exit events for elapsed simulated time. Returns the events generated."""
        with self._lock:
            elapsed_min = (now - self.last_tick).total_seconds() / 60
            if elapsed_min < 0 or elapsed_min > 24 * 60:
                # Clock jumped backwards or far ahead: snap to expected values
                self.snap(now, closed_lots)
                return []
            self.last_tick = now
            if elapsed_min == 0:
                return []
            follow = 1 - math.exp(-elapsed_min / 8.0)  # how far to move toward the target
            phi = AR_PHI_15 ** (elapsed_min / 15)
            dev_sd = AR_SD_15 * math.sqrt((1 - phi ** 2) / (1 - AR_PHI_15 ** 2))
            generated = []
            for lot_id, s in self.lots.items():
                s.dev = phi * s.dev + float(self.rng.normal(0, dev_sd))
                target = self._target(lot_id, now, closed_lots)
                gap = target - s.occupied
                churn = s.capacity * 0.004 * elapsed_min  # cars coming and going even at steady state
                enters = self.rng.poisson(max(0.0, gap * follow) + churn / 2)
                exits = self.rng.poisson(max(0.0, -gap * follow) + churn / 2)
                if enters:
                    self.ingest_event(lot_id, "enter", int(enters), now)
                    generated.append({"lot_id": lot_id, "kind": "enter", "count": int(enters)})
                if exits:
                    self.ingest_event(lot_id, "exit", int(exits), now)
                    generated.append({"lot_id": lot_id, "kind": "exit", "count": int(exits)})
                ov = self.overrides.get(lot_id)
                if ov and ov.mode == "full" and lot_id not in closed_lots:
                    # a lot filled from the demo panel stays full until the override ends
                    s.occupied = max(s.occupied, math.ceil(s.capacity * DEMO_FULL_FLOOR))
                s.updated_at = now
                self._record(s, now)
            return generated

    @staticmethod
    def _record(s: LotState, now: datetime) -> None:
        """Keep about one sample per minute for the last 90 minutes (trend and the prediction model)."""
        frac = s.occupied / s.capacity if s.capacity else 1.0
        if s.history and timedelta(0) <= now - s.history[-1][0] < timedelta(seconds=55):
            return
        s.history.append((now, frac))
        cutoff = now - timedelta(minutes=HISTORY_MINUTES)
        if s.history[0][0] < cutoff:
            s.history = [(t, f) for t, f in s.history if t >= cutoff]

    def snap(self, now: datetime, closed_lots: set[str]) -> None:
        with self._lock:
            self.last_tick = now
            for lot_id, s in self.lots.items():
                s.occupied = self._target(lot_id, now, closed_lots)
                s.updated_at = now
                s.history = [(now, s.occupied / s.capacity)]

    def _target(self, lot_id: str, now: datetime, closed_lots: set[str]) -> float:
        lot = LOTS_BY_ID[lot_id]
        s = self.lots[lot_id]
        ov = self.overrides.get(lot_id)
        if ov and now >= ov.until:
            del self.overrides[lot_id]
            ov = None
        if lot_id in closed_lots:
            return 0.0
        if ov:
            return float(s.capacity) if ov.mode == "full" else s.capacity * 0.15
        frac = base_fraction(lot["kind"], lot["attractiveness"], now, lot["event_zone"]) + s.dev
        return float(np.clip(frac, 0, 1)) * s.capacity

    # -- demo controls -----------------------------------------------------
    def demo_override(self, lot_id: str, mode: str, now: datetime, minutes: int) -> None:
        with self._lock:
            if mode == "normal":
                self.overrides.pop(lot_id, None)
                return
            self.overrides[lot_id] = DemoOverride(mode, now + timedelta(minutes=minutes))
            s = self.lots[lot_id]
            if mode == "full":
                # Fill it completely, so every lot shows "Full" (and sends the full-lot alert) at once
                delta = int(math.ceil(s.capacity - s.occupied))
            else:
                # Jump most of the way immediately so the demo is visible right away
                delta = int(round((s.capacity * 0.15 - s.occupied) * 0.9))
            if delta:
                self.ingest_event(lot_id, "enter" if delta > 0 else "exit", abs(delta), now)

    # -- read --------------------------------------------------------------
    def snapshot(self, lot_id: str, now: datetime, closed_reason: str | None = None) -> dict[str, Any]:
        with self._lock:
            s = self.lots[lot_id]
            frac = s.occupied / s.capacity if s.capacity else 1.0
            reported_full = bool(s.reported_full_until and now < s.reported_full_until)
            trend = "steady"
            if len(s.history) >= 2:
                old = [f for t, f in s.history if t <= now - timedelta(minutes=10)]
                ref = old[-1] if old else s.history[0][1]
                if frac - ref > 0.03:
                    trend = "filling"
                elif ref - frac > 0.03:
                    trend = "emptying"
            free = max(0, int(round(s.capacity - s.occupied)))
            if closed_reason:
                status = "closed"
            elif reported_full or frac >= 0.98:
                status = "full"
            elif frac >= 0.90:
                status = "nearly_full"
            elif frac >= 0.70:
                status = "busy"
            else:
                status = "open"
            return {
                "lot_id": lot_id,
                "capacity": s.capacity,
                "occupied": int(round(s.occupied)),
                "free": 0 if (reported_full or closed_reason) else free,
                "fraction": round(frac, 3),
                "status": status,
                "trend": trend,
                "reported_full": reported_full,
                "closed_reason": closed_reason,
                "updated_at": s.updated_at.isoformat(timespec="seconds"),
            }

    def fraction(self, lot_id: str) -> float:
        s = self.lots[lot_id]
        return s.occupied / s.capacity if s.capacity else 1.0

    def fraction_at(self, lot_id: str, when: datetime) -> float | None:
        """Occupancy fraction recorded at or just before `when` (None if we have no record that old)."""
        with self._lock:
            hist = self.lots[lot_id].history
            best = None
            for t, f in hist:
                if t <= when:
                    best = f
                else:
                    break
            return best
