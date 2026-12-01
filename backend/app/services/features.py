"""Feature engineering shared by model training and live prediction (TR-28)."""

from __future__ import annotations

from datetime import datetime

import numpy as np
import pandas as pd

from app.campus import LOTS, LOTS_BY_ID
from simulation.patterns import game_kickoff, is_holiday, week_of_semester

LOT_INDEX = {lot["id"]: i for i, lot in enumerate(LOTS)}
KINDS = ["commuter", "resident", "faculty", "garage", "visitor", "remote"]
KIND_INDEX = {k: i for i, k in enumerate(KINDS)}

FEATURE_COLUMNS = [
    "lot_idx", "kind_idx", "capacity", "dow", "minute_of_day", "week",
    "is_holiday", "is_game_day", "hours_to_kickoff",
]
CATEGORICAL_MASK = [True, True, False, False, False, False, False, False, False]


def _row(lot_id: str, t: datetime) -> list[float]:
    lot = LOTS_BY_ID[lot_id]
    d = t.date()
    kickoff = game_kickoff(d)
    hours_to_kickoff = (kickoff - (t.hour + t.minute / 60)) if kickoff is not None else 99.0
    return [
        LOT_INDEX[lot_id],
        KIND_INDEX[lot["kind"]],
        lot["capacity"],
        d.weekday(),
        t.hour * 60 + t.minute,
        week_of_semester(d),
        int(is_holiday(d)),
        int(kickoff is not None),
        hours_to_kickoff,
    ]


def build_features_many(pairs: list[tuple[str, datetime]]) -> pd.DataFrame:
    return pd.DataFrame([_row(lid, t) for lid, t in pairs], columns=FEATURE_COLUMNS, dtype=float)


def features_from_history(df: pd.DataFrame) -> pd.DataFrame:
    """Vectorized features for the history table (columns lot_id, timestamp, capacity)."""
    ts = pd.to_datetime(df["timestamp"])
    dates = ts.dt.date
    unique_dates = pd.Series(dates.unique())
    week_map = {d: week_of_semester(d) for d in unique_dates}
    hol_map = {d: int(is_holiday(d)) for d in unique_dates}
    kick_map = {d: game_kickoff(d) for d in unique_dates}
    hours = ts.dt.hour + ts.dt.minute / 60
    kick = dates.map(kick_map)
    out = pd.DataFrame({
        "lot_idx": df["lot_id"].map(LOT_INDEX),
        "kind_idx": df["lot_id"].map(lambda x: KIND_INDEX[LOTS_BY_ID[x]["kind"]]),
        "capacity": df["capacity"],
        "dow": ts.dt.weekday,
        "minute_of_day": ts.dt.hour * 60 + ts.dt.minute,
        "week": dates.map(week_map),
        "is_holiday": dates.map(hol_map),
        "is_game_day": kick.notna().astype(int),
        "hours_to_kickoff": np.where(kick.notna(), kick.astype(float) - hours, 99.0),
    })
    return out[FEATURE_COLUMNS]
