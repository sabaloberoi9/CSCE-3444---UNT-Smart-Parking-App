"""Make sure the prediction model and the street network exist (FR-7, FR-8, FR-9).

`./setup.sh` normally builds both. If either is missing when the API starts (for example setup was
interrupted, or there was no internet during setup), this runs in a background thread so the API is
usable right away: predictions use the historical-average fallback and routes use estimates until the
model and street data are ready, then they switch over without a restart.
"""

from __future__ import annotations

import logging
import threading
from typing import Any

log = logging.getLogger("unt_parking")


def prepare_in_background(svc: Any) -> threading.Thread:
    t = threading.Thread(target=_prepare, args=(svc,), name="prepare-assets", daemon=True)
    t.start()
    return t


def _prepare(svc: Any) -> None:
    settings = svc.settings
    # 1) prediction model
    if svc.predictor.method != "two_stage_model":
        svc.prediction_status = "training"
        try:
            import numpy as np

            import simulation.generate as gen
            from simulation.train_model import train

            history = settings.data_dir / "history.csv"
            if not history.exists():
                log.warning("history.csv missing - generating simulated parking history")
                gen.DATA_DIR = settings.data_dir
                gen.generate_history(np.random.default_rng(gen.SEED))
            log.warning("Prediction model missing or outdated - training it now (about a minute)")
            train(settings.model_path.parent.parent if settings.model_path.parent.name == "models"
                  else settings.data_dir.parent, verbose=False)
            svc.reload_predictor()
            log.warning("Prediction model ready: %s", svc.predictor.label)
        except Exception:  # noqa: BLE001
            svc.prediction_status = "fallback"
            log.exception("Could not train the prediction model; using the fallback")
    # 2) OpenStreetMap streets and footpaths
    if svc.router.network is None and settings.routing_provider in ("auto", "osm"):
        svc.router.status = "downloading street data"
        try:
            from simulation.fetch_osm import BBOX, compact, download

            import json

            data = compact(download(BBOX), BBOX)
            settings.osm_path.parent.mkdir(parents=True, exist_ok=True)
            tmp = settings.osm_path.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, separators=(",", ":")))
            tmp.replace(settings.osm_path)
            svc.router.load_network()
            log.warning("Street network ready: %s", svc.router.info()["offline_streets"])
        except Exception as e:  # noqa: BLE001
            svc.router.status = f"no street data ({type(e).__name__}); using online routing or estimates"
            log.warning("Could not download street data: %s", e)
