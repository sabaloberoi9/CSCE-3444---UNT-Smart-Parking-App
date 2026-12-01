"""App settings, read from environment variables (TR-52, TR-54, TR-68)."""

from __future__ import annotations

import os
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parents[1]
APP_VERSION = "2.0.0"
DEFAULT_JWT_SECRET = "dev-only-change-me-unt-parking-demo-secret"


def load_env_file(path: Path) -> list[str]:
    """Read KEY=value lines from backend/.env into the environment (TR-52).

    Variables that are already set win, so `DEMO_START=now uvicorn ...`, the tests and
    check_requirements.py keep working the same way. Returns the names it set.
    """
    if not path.is_file():
        return []
    loaded = []
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key, value = key.strip(), value.strip()
        if key.startswith("export "):
            key = key[len("export "):].strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
            value = value[1:-1]
        if key and key not in os.environ:
            os.environ[key] = value
            loaded.append(key)
    return loaded


load_env_file(BACKEND_DIR / ".env")


class Settings:
    def __init__(self) -> None:
        self.env = os.getenv("APP_ENV", "development")
        # Demo mode: simulated data, demo control panel enabled, "Simulated data" label shown (TR-69)
        self.demo_mode = os.getenv("DEMO_MODE", "true").lower() == "true"
        # Data source switch (TR-68): "simulated" now; a real UNT feed can be added later
        self.data_source = os.getenv("DATA_SOURCE", "simulated")
        self.data_dir = Path(os.getenv("DATA_DIR", BACKEND_DIR / "data"))
        self.model_path = Path(os.getenv("MODEL_PATH", BACKEND_DIR / "models" / "occupancy_model.joblib"))
        self.db_path = Path(os.getenv("DB_PATH", self.data_dir / "app.db"))
        # Never use this default outside a class demo. ./setup.sh writes a random JWT_SECRET to backend/.env
        self.jwt_secret = os.getenv("JWT_SECRET", DEFAULT_JWT_SECRET)
        self.jwt_hours = int(os.getenv("JWT_HOURS", "12"))
        # Routing (FR-8, FR-9): "auto" = offline OpenStreetMap streets (data/osm_network.json), then an online
        # OSRM server for trips that start outside that area, then a straight-line estimate.
        # "osm" = offline only, "osrm" = online first, "simple" = estimate only.
        self.routing_provider = os.getenv("ROUTING_PROVIDER", "auto")
        self.routing_online = os.getenv("ROUTING_ONLINE", "true").lower() == "true"
        self.osrm_url = os.getenv("OSRM_URL", "https://routing.openstreetmap.de/routed-car")
        self.osrm_foot_url = os.getenv("OSRM_FOOT_URL", "https://routing.openstreetmap.de/routed-foot")
        self.osm_path = Path(os.getenv("OSM_PATH", self.data_dir / "osm_network.json"))
        # At API start-up, train the prediction model and download street data if they are missing
        self.auto_prepare = os.getenv("AUTO_PREPARE", "true").lower() == "true"
        self.tick_seconds = float(os.getenv("TICK_SECONDS", "2"))
        # Demo clock start: "auto" = today (or the next weekday) at 9:15 AM, "now" = real time,
        # or an ISO time such as 2026-09-21T09:50
        self.demo_start = os.getenv("DEMO_START", "auto")


settings = Settings()
