"""Occupancy prediction (FR-7, TR-28 .. TR-32).

predict_many() returns, for each (lot, arrival time), the predicted fraction occupied, the predicted
number of open spaces and the probability the lot is full when the student gets there.

The trained model (simulation/train_model.py) has two stages:
  1. a gradient-boosting calendar model: how full the lot normally is at that moment;
  2. a learned live correction: how much of the lot's current difference from normal (and its
     15-minute trend) is still there `h` minutes later. Coefficients a_h, b_h and the forecast
     spread sigma_h were fitted for h = 15 ... 240 minutes; we interpolate between them.

Fallback order if something is missing (TR-32): trained model -> historical average from
history.csv -> simulated demand pattern. Older (v1.0) model files still load: they use the calendar
model with the old 45-minute exponential nudge.
"""

from __future__ import annotations

import math
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np

from app.campus import LOTS_BY_ID
from app.services.features import build_features_many
from simulation.patterns import base_fraction

FULL_FRACTION = 0.98
V1_NUDGE_DECAY_MIN = 45.0
MAX_TREND = 0.05

METHOD_LABELS = {
    "two_stage_model": "Gradient boosting + live correction",
    "model": "Gradient boosting (v1)",
    "historical_average": "Historical average",
    "pattern": "Simulated demand pattern",
}


def _norm_cdf(x: float) -> float:
    return 0.5 * (1 + math.erf(x / math.sqrt(2)))


@dataclass
class Prediction:
    lot_id: str
    at: datetime
    predicted_fraction: float
    predicted_free: int
    fill_probability: float
    method: str
    minutes_ahead: float = 0.0

    def to_dict(self) -> dict[str, Any]:
        return {
            "lot_id": self.lot_id,
            "at": self.at.isoformat(timespec="minutes"),
            "minutes_ahead": round(self.minutes_ahead),
            "predicted_fraction": round(self.predicted_fraction, 3),
            "predicted_free": self.predicted_free,
            "fill_probability": round(self.fill_probability, 3),
            "method": self.method,
        }


class Predictor:
    def __init__(self, model_path: Path, history_path: Path | None = None) -> None:
        self.model = None
        self.version = 0
        self.method = "pattern"
        self.resid_std = 0.07
        self.horizons: list[int] = []
        self.coef: list[list[float]] = []
        self.sigma: list[float] = []
        self.trained_at: str | None = None
        self.load_error: str | None = None
        self._hist: dict[tuple[str, int, int], float] | None = None
        if model_path.exists():
            try:
                import joblib

                bundle = joblib.load(model_path)
                self.model = bundle["model"]
                self.resid_std = float(bundle.get("resid_std", self.resid_std))
                self.version = int(bundle.get("version", 1))
                self.trained_at = bundle.get("trained_at")
                if self.version >= 2:
                    self.horizons = list(bundle["horizons"])
                    self.coef = [list(c) for c in bundle["coef"]]
                    self.sigma = list(bundle["sigma"])
                    self.method = "two_stage_model"
                else:
                    self.method = "model"
            except Exception as e:  # noqa: BLE001 - fall back if the model file is incompatible
                self.model = None
                self.load_error = f"{type(e).__name__}: {e}"
        if self.model is None and history_path is not None and history_path.exists():
            self._load_history(history_path)

    @property
    def label(self) -> str:
        return METHOD_LABELS.get(self.method, self.method)

    def _load_history(self, path: Path) -> None:
        import pandas as pd

        df = pd.read_csv(path, parse_dates=["timestamp"])
        df["frac"] = df["occupied"] / df["capacity"]
        df["dow"] = df["timestamp"].dt.weekday
        df["slot"] = (df["timestamp"].dt.hour * 60 + df["timestamp"].dt.minute) // 15
        self._hist = df.groupby(["lot_id", "dow", "slot"])["frac"].mean().to_dict()
        self.method = "historical_average"

    # ------------------------------------------------------------------ stage 1
    def base_fractions(self, pairs: list[tuple[str, datetime]]) -> list[float]:
        """Expected occupancy fraction for each (lot, time) from the calendar alone."""
        if not pairs:
            return []
        if self.model is not None:
            preds = self.model.predict(build_features_many(pairs))
            return [float(np.clip(p, 0, 1)) for p in preds]
        out = []
        for lot_id, t in pairs:
            if self._hist is not None:
                key = (lot_id, t.weekday(), (t.hour * 60 + t.minute) // 15)
                if key in self._hist:
                    out.append(float(self._hist[key]))
                    continue
            lot = LOTS_BY_ID[lot_id]
            out.append(min(1.0, base_fraction(lot["kind"], lot["attractiveness"], t, lot["event_zone"])))
        return out

    # ------------------------------------------------------------------ stage 2
    def correction(self, minutes_ahead: float) -> tuple[float, float, float]:
        """(a, b, sigma) for any horizon: learned table, interpolated; decays smoothly past the table."""
        m = max(0.0, minutes_ahead)
        if self.version >= 2 and self.horizons:
            hs = self.horizons
            if m <= hs[0]:
                # between "now" (we know the lot exactly: a=1, b=0, small spread) and the first horizon
                t = m / hs[0]
                a0, b0 = self.coef[0]
                return 1 + t * (a0 - 1), t * b0, 0.01 + t * (self.sigma[0] - 0.01)
            if m >= hs[-1]:
                a_last, b_last = self.coef[-1]
                a_prev = self.coef[-2][0] if len(self.coef) > 1 else a_last
                step = hs[-1] - hs[-2] if len(hs) > 1 else 15
                decay = math.log(max(a_prev, 1e-6) / max(a_last, 1e-6)) / step if a_last > 0 else 0.01
                f = math.exp(-max(decay, 1e-4) * (m - hs[-1]))
                return a_last * f, b_last * f, max(self.sigma[-1], self.resid_std * (1 - f) + self.sigma[-1] * f)
            i = int(np.searchsorted(hs, m)) - 1
            t = (m - hs[i]) / (hs[i + 1] - hs[i])
            a = self.coef[i][0] + t * (self.coef[i + 1][0] - self.coef[i][0])
            b = self.coef[i][1] + t * (self.coef[i + 1][1] - self.coef[i][1])
            s = self.sigma[i] + t * (self.sigma[i + 1] - self.sigma[i])
            return a, b, s
        # v1.0 behaviour: hand-tuned exponential nudge, no trend term
        a = math.exp(-m / V1_NUDGE_DECAY_MIN)
        return a, 0.0, self.resid_std * (0.5 + 0.5 * min(1.0, m / 60))

    def predict_many(
        self,
        requests: list[tuple[str, datetime]],
        now: datetime,
        live_fraction: dict[str, float],
        capacity: dict[str, int],
        unavailable: set[str] | None = None,
        recent_fraction: dict[str, float] | None = None,
        unavailable_at: set[tuple[str, datetime]] | None = None,
    ) -> list[Prediction]:
        """Batch prediction.

        live_fraction: occupancy fraction right now; recent_fraction: 15 minutes ago (for the trend).
        `unavailable` lots (closed / reserved / reported full) get fill_probability 1 at every time asked
        about; `unavailable_at` does the same for single (lot, time) requests, so a whole forecast with a
        closure in the middle is still one model call.
        """
        unavailable = unavailable or set()
        unavailable_at = unavailable_at or set()
        recent_fraction = recent_fraction or {}
        lot_ids = list(dict.fromkeys(lid for lid, _ in requests))
        earlier = now - timedelta(minutes=15)
        ref = self.base_fractions([(lid, now) for lid in lot_ids] + [(lid, earlier) for lid in lot_ids])
        base_now = dict(zip(lot_ids, ref[:len(lot_ids)]))
        base_earlier = dict(zip(lot_ids, ref[len(lot_ids):]))
        base_at = self.base_fractions(requests)

        results = []
        for (lot_id, at), base in zip(requests, base_at):
            minutes_ahead = max(0.0, (at - now).total_seconds() / 60)
            a, b, sigma = self.correction(minutes_ahead)
            frac = base
            if lot_id in live_fraction:
                r_now = live_fraction[lot_id] - base_now[lot_id]
                r_prev = recent_fraction.get(lot_id)
                trend = (r_now - (r_prev - base_earlier[lot_id])) if r_prev is not None else 0.0
                # the trend coefficient was learned from small 15-minute wiggles; keep it in that range
                trend = max(-MAX_TREND, min(MAX_TREND, trend))
                frac = base + a * r_now + b * trend
            else:
                sigma = max(sigma, self.resid_std)  # no live data: calendar uncertainty
            frac = float(np.clip(frac, 0, 1))
            fill_p = 1 - _norm_cdf((FULL_FRACTION - frac) / max(sigma, 1e-3))
            if lot_id in unavailable or (lot_id, at) in unavailable_at:
                fill_p, frac = 1.0, 1.0
            cap = capacity[lot_id]
            results.append(Prediction(lot_id, at, frac, max(0, int(round(cap * (1 - frac)))),
                                      float(np.clip(fill_p, 0, 1)), self.method, minutes_ahead))
        return results

    def info(self) -> dict[str, Any]:
        return {
            "method": self.method,
            "label": self.label,
            "version": self.version,
            "trained_at": self.trained_at,
            "load_error": self.load_error,
            "uses_live_data": self.method in ("two_stage_model", "model"),
        }
