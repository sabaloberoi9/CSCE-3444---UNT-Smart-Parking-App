"""Train and evaluate the parking prediction model on SIMULATED data (FR-7, TR-28 .. TR-32, TR-70).

Run from the backend folder (after simulation.generate):
    python -m simulation.train_model

The model has two stages:

1. Calendar model - gradient boosting (scikit-learn HistGradientBoostingRegressor) that learns how full
   each lot normally is from the lot, weekday, time of day, week of semester, holidays and game days.
2. Live correction - learned from the same history: how much of "right now the lot is fuller (or emptier)
   than normal" is still there 15, 30, 60 ... 240 minutes later. For each horizon h it fits
       residual(t + h) = a_h * residual(t) + b_h * (residual(t) - residual(t - 15 min))
   by least squares on out-of-fold residuals, so the app's forecasts react to what the lot is doing today.

Evaluation: train on weeks 1-12, test on weeks 13-16, and compare against simple baselines at several
horizons. The deployed calendar model is then refit on all 16 weeks. Results go to models/metrics.json.
Accuracy describes the simulation, not real campus conditions.
"""

from __future__ import annotations

import json
import math
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import Any

import joblib
import numpy as np
import pandas as pd
from sklearn.ensemble import HistGradientBoostingRegressor

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.services.features import CATEGORICAL_MASK, FEATURE_COLUMNS, features_from_history  # noqa: E402
from simulation.patterns import SEMESTER_START  # noqa: E402

ROOT = Path(__file__).resolve().parents[1]
TRAIN_WEEKS = 12
FOLDS = [(1, 3), (4, 6), (7, 9), (10, 12)]  # out-of-fold residuals for the live-correction stage
HORIZONS = list(range(15, 241, 15))          # minutes ahead
REPORT_HORIZONS = [15, 30, 60, 120, 240]
FULL_FRACTION = 0.98                          # "no space" threshold used by the app
OLD_NUDGE_DECAY_MIN = 45.0                    # v1.0 hand-tuned correction, kept as a baseline
MODEL_VERSION = 2


def _gbm() -> HistGradientBoostingRegressor:
    return HistGradientBoostingRegressor(
        categorical_features=CATEGORICAL_MASK,
        max_iter=400,
        learning_rate=0.08,
        max_leaf_nodes=63,
        random_state=3444,
    )


def _norm_cdf(x: np.ndarray) -> np.ndarray:
    return 0.5 * (1 + np.vectorize(math.erf)(x / math.sqrt(2)))


def load_history(path: Path) -> pd.DataFrame:
    df = pd.read_csv(path)
    df["timestamp"] = pd.to_datetime(df["timestamp"])
    df = df.sort_values(["lot_id", "timestamp"]).reset_index(drop=True)
    df["week"] = (df["timestamp"].dt.normalize() - pd.Timestamp(SEMESTER_START)).dt.days // 7 + 1
    df["frac"] = df["occupied"] / df["capacity"]
    return df


def _shifted(df: pd.DataFrame, col: str, steps: int) -> pd.Series:
    """Value `steps` 15-minute intervals later (negative = earlier) within the same lot."""
    return df.groupby("lot_id")[col].shift(-steps)


def fit_live_correction(df: pd.DataFrame, rows: np.ndarray) -> dict[int, tuple[float, float, float]]:
    """Least-squares (a_h, b_h) and residual spread sigma_h for each horizon, using df['res'] on `rows`."""
    out: dict[int, tuple[float, float, float]] = {}
    prev = _shifted(df, "res", -1)
    for h in HORIZONS:
        fut = _shifted(df, "res", h // 15)
        ok = rows & fut.notna().to_numpy() & prev.notna().to_numpy()
        r_now = df.loc[ok, "res"].to_numpy()
        trend = r_now - prev[ok].to_numpy()
        A = np.c_[r_now, trend]
        sol, *_ = np.linalg.lstsq(A, fut[ok].to_numpy(), rcond=None)
        sigma = float(np.std(fut[ok].to_numpy() - A @ sol))
        out[h] = (float(sol[0]), float(sol[1]), sigma)
    return out


def train(root: Path = ROOT, verbose: bool = True) -> dict[str, Any]:
    started = time.time()
    data, model_dir = root / "data", root / "models"
    df = load_history(data / "history.csv")
    X = features_from_history(df)
    y = df["frac"].to_numpy()
    cap = df["capacity"].to_numpy()
    train_rows = (df["week"] <= TRAIN_WEEKS).to_numpy()
    test_rows = ~train_rows

    # ---- stage 1: calendar model, with out-of-fold predictions for the training weeks -------------
    base = np.full(len(df), np.nan)
    for a, b in FOLDS:
        fold = ((df["week"] >= a) & (df["week"] <= b)).to_numpy()
        base[fold] = _gbm().fit(X[train_rows & ~fold], y[train_rows & ~fold]).predict(X[fold])
    eval_model = _gbm().fit(X[train_rows], y[train_rows])
    base[test_rows] = eval_model.predict(X[test_rows])
    base = np.clip(base, 0, 1)
    df["base"] = base
    df["res"] = df["frac"] - df["base"]

    # ---- stage 2: live correction learned on training weeks only ----------------------------------
    corr = fit_live_correction(df, train_rows)
    sigma_now = float(np.std(df.loc[train_rows, "res"]))  # spread of the calendar model alone

    # ---- evaluation on weeks 13-16 -----------------------------------------------------------------
    cal_mae = float(np.mean(np.abs(base[test_rows] - y[test_rows]) * cap[test_rows]))
    tr = df[train_rows].copy()
    tr["dow"] = tr["timestamp"].dt.weekday
    tr["mod"] = tr["timestamp"].dt.hour * 60 + tr["timestamp"].dt.minute
    avg = tr.groupby(["lot_id", "dow", "mod"])["frac"].mean()
    hist_keys = pd.MultiIndex.from_arrays([df["lot_id"], df["timestamp"].dt.weekday,
                                           df["timestamp"].dt.hour * 60 + df["timestamp"].dt.minute])
    df["hist_avg"] = avg.reindex(hist_keys).to_numpy()

    prev_res = _shifted(df, "res", -1)
    horizons_report: list[dict[str, Any]] = []
    fill_report: dict[str, Any] = {}
    for h in REPORT_HORIZONS:
        k = h // 15
        fut_frac = _shifted(df, "frac", k)
        fut_base = _shifted(df, "base", k)
        fut_hist = _shifted(df, "hist_avg", k)
        ok = test_rows & fut_frac.notna().to_numpy() & prev_res.notna().to_numpy()
        truth = fut_frac[ok].to_numpy()
        c = cap[ok]
        r_now = df.loc[ok, "res"].to_numpy()
        trend = r_now - prev_res[ok].to_numpy()
        a, b, sigma = corr[h]
        preds = {
            "persistence": df.loc[ok, "frac"].to_numpy(),
            "historical_average": fut_hist[ok].to_numpy(),
            "calendar_model": fut_base[ok].to_numpy(),
            "v1_hand_tuned_nudge": np.clip(fut_base[ok].to_numpy() + r_now * math.exp(-h / OLD_NUDGE_DECAY_MIN), 0, 1),
            "two_stage_model": np.clip(fut_base[ok].to_numpy() + a * r_now + b * trend, 0, 1),
        }
        row: dict[str, Any] = {"minutes_ahead": h}
        for name, p in preds.items():
            row[name] = round(float(np.nanmean(np.abs(p - truth) * c)), 2)
        horizons_report.append(row)

        if h in (30, 60):
            p = preds["two_stage_model"]
            fill_p = 1 - _norm_cdf((FULL_FRACTION - p) / max(sigma, 1e-3))
            actual_full = truth >= FULL_FRACTION
            said_full = fill_p >= 0.5
            tp = int(np.sum(actual_full & said_full))
            fn = int(np.sum(actual_full & ~said_full))
            fp = int(np.sum(~actual_full & said_full))
            # Calibration: when we say "x% chance it's full", how often is it actually full?
            bins = [0, 0.1, 0.3, 0.5, 0.7, 0.9, 1.0001]
            calib = []
            for lo, hi in zip(bins, bins[1:]):
                m = (fill_p >= lo) & (fill_p < hi)
                if m.sum() >= 30:
                    calib.append({"predicted": f"{int(lo * 100)}-{min(100, int(hi * 100))}%",
                                  "cases": int(m.sum()),
                                  "actually_full": round(float(actual_full[m].mean()), 3)})
            fill_report[f"{h}_min"] = {
                "accuracy": round(float(np.mean(actual_full == said_full)), 4),
                "precision": round(tp / (tp + fp), 4) if tp + fp else None,
                "recall": round(tp / (tp + fn), 4) if tp + fn else None,
                "brier_score": round(float(np.mean((fill_p - actual_full) ** 2)), 4),
                "calibration": calib,
            }

    # ---- deployment model: refit the calendar stage on all 16 weeks -------------------------------
    deploy_model = _gbm().fit(X, y)

    model_dir.mkdir(exist_ok=True)
    bundle = {
        "version": MODEL_VERSION,
        "model": deploy_model,
        "features": FEATURE_COLUMNS,
        "horizons": HORIZONS,
        "coef": [[corr[h][0], corr[h][1]] for h in HORIZONS],
        "sigma": [corr[h][2] for h in HORIZONS],
        "sigma_calendar": sigma_now,
        "resid_std": sigma_now,
        "full_fraction": FULL_FRACTION,
        "trained_at": datetime.now().isoformat(timespec="seconds"),
    }
    tmp = model_dir / "occupancy_model.joblib.tmp"
    joblib.dump(bundle, tmp)
    tmp.replace(model_dir / "occupancy_model.joblib")  # atomic: the API never sees a half-written file

    h30 = next(r for r in horizons_report if r["minutes_ahead"] == 30)
    h60 = next(r for r in horizons_report if r["minutes_ahead"] == 60)
    metrics = {
        "data": "SIMULATED - accuracy reflects the simulation, not real UNT parking conditions",
        "model": "Two-stage: gradient boosting calendar model + learned live correction",
        "model_version": MODEL_VERSION,
        "train_weeks": f"1-{TRAIN_WEEKS}",
        "test_weeks": f"{TRAIN_WEEKS + 1}-16",
        "deployed_on_weeks": "1-16",
        "train_rows": int(train_rows.sum()),
        "test_rows": int(test_rows.sum()),
        "features": FEATURE_COLUMNS + ["live occupancy now", "live occupancy 15 min ago"],
        "headline": {
            "mae_spaces_30_min": h30["two_stage_model"],
            "mae_spaces_60_min": h60["two_stage_model"],
            "baseline_historical_average_30_min": h30["historical_average"],
            "improvement_vs_historical_average_30_min":
                f"{100 * (1 - h30['two_stage_model'] / h30['historical_average']):.0f}%",
        },
        # calendar stage alone, comparable with the v1.0 numbers
        "model_mae_spaces": round(cal_mae, 2),
        "baseline_hist_avg_mae_spaces": h30["historical_average"],
        "mae_spaces_by_horizon": horizons_report,
        "fill_prediction": fill_report,
        "live_correction": [{"minutes_ahead": h, "a": round(corr[h][0], 3), "b": round(corr[h][1], 3),
                             "sigma": round(corr[h][2], 4)} for h in HORIZONS],
        "full_threshold": FULL_FRACTION,
        "training_seconds": round(time.time() - started, 1),
    }
    (model_dir / "metrics.json").write_text(json.dumps(metrics, indent=2))
    if verbose:
        print(json.dumps({k: metrics[k] for k in ("model", "headline", "mae_spaces_by_horizon")}, indent=2))
        print(f"Saved {model_dir / 'occupancy_model.joblib'} in {metrics['training_seconds']} s")
    return metrics


def main() -> None:
    if not (ROOT / "data" / "history.csv").exists():
        print("data/history.csv not found - run `python -m simulation.generate` first")
        raise SystemExit(1)
    train(ROOT)


if __name__ == "__main__":
    main()
