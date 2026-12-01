"""Download the street and footpath network around UNT from OpenStreetMap (FR-8, FR-9, FR-29, TR-13).

Run once from the backend folder (setup.sh does this for you; needs internet):
    python -m simulation.fetch_osm

It asks the public Overpass API for every way tagged `highway=*` (roads, parking aisles, sidewalks,
footpaths, stairs ...) inside a box that covers the Denton campus, Discovery Park and the South Denton
demo locations, and saves a compact copy to data/osm_network.json. After that, driving and walking
directions work fully offline. Data © OpenStreetMap contributors, available under the ODbL.
"""

from __future__ import annotations

import argparse
import json
import ssl
import sys
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "data" / "osm_network.json"
# south, west, north, east: UNT main campus, Discovery Park (north), I-35E, South Denton
BBOX = (33.170, -97.185, 33.268, -97.095)
MIRRORS = [
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
]
KEEP_TAGS = {"highway", "name", "ref", "oneway", "junction", "access", "motor_vehicle", "vehicle", "motorcar",
             "foot", "footway", "sidewalk", "service", "maxspeed", "wheelchair", "incline", "surface", "area",
             "bridge", "tunnel", "layer"}
SKIP_HIGHWAY = {"proposed", "construction", "abandoned", "razed", "platform", "raceway", "bus_guideway",
                "elevator", "corridor", "bus_stop", "escape", "emergency_bay", "rest_area", "services"}


def ssl_context() -> ssl.SSLContext:
    """Use certifi's certificates when available (python.org builds on macOS often have none)."""
    try:
        import certifi

        return ssl.create_default_context(cafile=certifi.where())
    except Exception:  # noqa: BLE001
        return ssl.create_default_context()


def query(bbox: tuple[float, float, float, float]) -> str:
    s, w, n, e = bbox
    skip = "|".join(sorted(SKIP_HIGHWAY))
    return (f'[out:json][timeout:180];'
            f'way["highway"]["highway"!~"^({skip})$"]({s},{w},{n},{e});'
            f'out body qt;>;out skel qt;')


def download(bbox: tuple[float, float, float, float], timeout: int = 200) -> dict[str, Any]:
    body = urllib.parse.urlencode({"data": query(bbox)}).encode()
    errors = []
    for url in MIRRORS:
        req = urllib.request.Request(url, data=body, headers={
            "User-Agent": "UNT-Smart-Parking-CSCE3444/1.0 (student class project)",
            "Content-Type": "application/x-www-form-urlencoded",
        })
        try:
            print(f"Downloading OpenStreetMap roads and paths from {url} ...", flush=True)
            started = time.time()
            with urllib.request.urlopen(req, timeout=timeout, context=ssl_context()) as resp:  # noqa: S310
                raw = resp.read()
            print(f"  {len(raw) / 1e6:.1f} MB in {time.time() - started:.0f} s", flush=True)
            return json.loads(raw)
        except Exception as e:  # noqa: BLE001 - try the next mirror
            errors.append(f"{url}: {type(e).__name__}: {e}")
            print(f"  failed: {type(e).__name__}: {e}", flush=True)
    raise RuntimeError("Could not download OpenStreetMap data:\n  " + "\n  ".join(errors))


def compact(overpass: dict[str, Any], bbox: tuple[float, float, float, float]) -> dict[str, Any]:
    """Overpass JSON -> the small format the router loads (only the nodes the kept ways use)."""
    coords: dict[int, tuple[float, float]] = {}
    ways = []
    for el in overpass.get("elements", []):
        if el.get("type") == "node":
            coords[el["id"]] = (el["lat"], el["lon"])
    for el in overpass.get("elements", []):
        if el.get("type") != "way":
            continue
        tags = {k: v for k, v in (el.get("tags") or {}).items() if k in KEEP_TAGS}
        if not tags.get("highway") or tags["highway"] in SKIP_HIGHWAY:
            continue
        nodes = [n for n in el.get("nodes", []) if n in coords]
        if len(nodes) >= 2:
            ways.append({"id": el["id"], "nodes": nodes, "tags": tags})
    used = sorted({n for w in ways for n in w["nodes"]})
    return {
        "source": "© OpenStreetMap contributors (ODbL), via the Overpass API",
        "fetched_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "bbox": list(bbox),
        "node_ids": used,
        "lat": [round(coords[n][0], 7) for n in used],
        "lng": [round(coords[n][1], 7) for n in used],
        "ways": ways,
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--out", type=Path, default=OUT)
    ap.add_argument("--force", action="store_true", help="download again even if the file exists")
    args = ap.parse_args()
    if args.out.exists() and not args.force:
        print(f"{args.out} already exists (use --force to download again)")
        return
    data = compact(download(BBOX), BBOX)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    tmp = args.out.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, separators=(",", ":")))
    tmp.replace(args.out)
    from app.services.osm_router import OsmNetwork

    net = OsmNetwork(data)
    print(f"Saved {args.out} ({args.out.stat().st_size / 1e6:.1f} MB): {len(data['ways']):,} ways, "
          f"{net.drive.nodes:,} driving nodes, {net.walk.nodes:,} walking nodes")


if __name__ == "__main__":
    main()
