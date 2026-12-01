"""Stand-alone simulated sensor feed (TR-60, TR-68).

By default the API runs its own built-in simulated feed. To prove the app works with
an *external* data source - the way real gate counters or cameras would plug in -
start the API with DATA_SOURCE=external and run this script in a second terminal:

    DATA_SOURCE=external uvicorn app.main:app --port 8000
    python -m simulation.live_feed --api http://localhost:8000

It logs in as the demo admin and posts enter/exit events to /api/v1/admin/ingest/events.
"""

from __future__ import annotations

import argparse
import json
import random
import sys
import time
import urllib.request
from datetime import datetime
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.campus import LOTS  # noqa: E402
from simulation.patterns import base_fraction  # noqa: E402


def _post(url: str, body: dict, token: str | None = None) -> dict:
    req = urllib.request.Request(url, data=json.dumps(body).encode(), method="POST",
                                 headers={"Content-Type": "application/json",
                                          **({"Authorization": f"Bearer {token}"} if token else {})})
    with urllib.request.urlopen(req, timeout=10) as resp:  # noqa: S310
        return json.loads(resp.read())


def _get(url: str) -> dict:
    with urllib.request.urlopen(url, timeout=10) as resp:  # noqa: S310
        return json.loads(resp.read())


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--api", default="http://localhost:8000")
    parser.add_argument("--interval", type=float, default=3.0, help="seconds between batches")
    args = parser.parse_args()
    base = args.api.rstrip("/") + "/api/v1"

    token = _post(f"{base}/auth/login", {"email": "pat.admin@demo.local", "password": "demo1234"})["token"]
    print("Sending simulated enter/exit events. Ctrl+C to stop.")
    rng = random.Random(3444)
    while True:
        lots = {lot["id"]: lot for lot in _get(f"{base}/lots")}
        now = datetime.fromisoformat(_get(f"{base}/meta")["clock"]["now"])
        for lot in LOTS:
            live = lots[lot["id"]]["availability"]
            target = min(1.0, base_fraction(lot["kind"], lot["attractiveness"], now, lot["event_zone"])) * live["capacity"]
            gap = target - live["occupied"]
            kind = "enter" if gap > 0 else "exit"
            count = max(1, int(abs(gap) * 0.3)) if abs(gap) >= 1 else rng.randint(0, 2)
            if count:
                _post(f"{base}/admin/ingest/events", {"lot_id": lot["id"], "kind": kind, "count": min(count, 500)}, token)
        print(f"{now:%H:%M} batch sent")
        time.sleep(args.interval)


if __name__ == "__main__":
    main()
