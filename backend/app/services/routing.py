"""Driving and walking routes (FR-8, FR-9, FR-21, FR-23, TR-13 .. TR-18).

Providers, tried in this order with ROUTING_PROVIDER=auto (the default):
  osm       offline A* routing on the real OpenStreetMap streets, sidewalks and footpaths around UNT
            (data/osm_network.json, downloaded once by `python -m simulation.fetch_osm`). One-way streets,
            stairs and accessible paths are respected. Turn-by-turn maneuvers come with every route.
  osrm      an online OSRM server (FOSSGIS servers for car and foot by default). Used when a trip starts
            outside the downloaded area, e.g. driving in from Dallas.
  estimate  straight-line estimate with a detour factor. Always works; used only when nothing else can.
No free provider includes live traffic (TR-16).
"""

from __future__ import annotations

import json
import threading
import time
import urllib.request
from collections import OrderedDict
from dataclasses import asdict, dataclass, field
from pathlib import Path
from typing import Any

from app.campus import BUILDINGS_BY_ID
from app.services.geo import haversine_m
from app.services.osm_router import (
    OsmNetwork,
    bearing_deg,
    build_maneuvers,
    compass_word,
    fmt_distance,
    load_network,
)

# mode -> (detour factor, metres per minute)
_WALK = (1.25, 80.0)
_WALK_ACCESSIBLE = (1.35, 65.0)
ONLINE_BACKOFF_S = 120.0

PROVIDER_LABELS = {
    "osm": "OpenStreetMap streets and paths (offline)",
    "osrm": "OpenStreetMap via OSRM (online)",
    "estimate": "Estimated (no street data)",
}


@dataclass
class Route:
    mode: str
    distance_m: float
    duration_min: float
    polyline: list[list[float]]
    steps: list[str] = field(default_factory=list)
    provider: str = "estimate"
    maneuvers: list[dict[str, Any]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        d = asdict(self)
        d["distance_m"] = round(self.distance_m)
        d["duration_min"] = round(self.duration_min, 1)
        d["provider_label"] = PROVIDER_LABELS.get(self.provider, self.provider)
        return d


def steps_from_maneuvers(maneuvers: list[dict[str, Any]]) -> list[str]:
    out = []
    for m in maneuvers:
        if m["type"] == "arrive" or not m.get("distance_m"):
            out.append(m["text"])
        else:
            out.append(f"{m['text']} · {fmt_distance(m['distance_m'])}")
    return out


# ---- estimate ---------------------------------------------------------------------------------------
def _drive_estimate_min(straight_m: float) -> float:
    dist = straight_m * 1.35
    city = min(dist, 3000.0)
    highway = max(0.0, dist - 3000.0)
    return city / 1000 / 30 * 60 + highway / 1000 / 75 * 60 + 2.0  # +2 min to turn in and park


def _simple(mode: str, a: tuple[float, float], b: tuple[float, float], accessible: bool, dest_name: str) -> Route:
    straight = haversine_m(a[0], a[1], b[0], b[1])
    corner = (b[0], a[1])  # go north/south first, then east/west
    if mode == "drive":
        dist = straight * 1.35
        duration = _drive_estimate_min(straight)
    else:
        factor, mpm = _WALK_ACCESSIBLE if accessible else _WALK
        dist = straight * factor
        duration = dist / mpm
    pts = [a, corner, b]
    leg1 = haversine_m(a[0], a[1], corner[0], corner[1])
    leg2 = haversine_m(corner[0], corner[1], b[0], b[1])
    maneuvers: list[dict[str, Any]] = []
    along = 0.0
    if leg1 > 15:
        maneuvers.append({"type": "depart", "modifier": None,
                          "text": f"Head {compass_word(bearing_deg(*a, *corner))}", "lat": a[0], "lng": a[1],
                          "distance_m": round(leg1), "along_m": 0})
        along = leg1
    if leg2 > 15:
        brg_in = bearing_deg(*a, *corner) if leg1 > 15 else None
        brg_out = bearing_deg(*corner, *b)
        if brg_in is None:
            text, typ = f"Head {compass_word(brg_out)}", "depart"
        else:
            right = ((brg_out - brg_in + 540) % 360 - 180) > 0
            text, typ = f"Turn {'right' if right else 'left'} and head {compass_word(brg_out)}", "turn"
        maneuvers.append({"type": typ, "modifier": None if typ == "depart" else ("right" if "right" in text else "left"),
                          "text": text, "lat": corner[0], "lng": corner[1], "distance_m": round(leg2),
                          "along_m": round(along)})
        along += leg2
    if accessible and mode == "walk":
        dest_name = f"{dest_name} (accessible route: ramps, no stairs)"
    maneuvers.append({"type": "arrive", "modifier": None, "text": f"Arrive at {dest_name}", "lat": b[0],
                      "lng": b[1], "distance_m": 0, "along_m": round(along)})
    return Route(mode, dist, duration, [list(p) for p in pts], steps_from_maneuvers(maneuvers), "estimate", maneuvers)


# ---- online OSRM ------------------------------------------------------------------------------------
def _ssl_context():
    import ssl

    try:
        import certifi

        return ssl.create_default_context(cafile=certifi.where())
    except Exception:  # noqa: BLE001
        return ssl.create_default_context()


def _osrm_text(step: dict[str, Any], mode: str, dest_name: str) -> str:
    m = step["maneuver"]
    typ, mod = m.get("type", "turn"), m.get("modifier") or "straight"
    name = step.get("name") or step.get("ref") or ("the road" if mode == "drive" else "the walkway")
    side = mod.replace("slight ", "").replace("sharp ", "")
    if typ == "depart":
        return f"Head {compass_word(m.get('bearing_after', 0))} on {name}"
    if typ == "arrive":
        return f"Arrive at {dest_name}" + (f", on your {side}" if side in ("left", "right") else "")
    if typ in ("roundabout", "rotary"):
        return f"At the roundabout, take exit {m.get('exit', 1)} onto {name}"
    if typ in ("exit roundabout", "exit rotary"):
        return f"Exit the roundabout onto {name}"
    if typ == "merge":
        return f"Merge {side} onto {name}" if side in ("left", "right") else f"Merge onto {name}"
    if typ == "on ramp":
        return f"Take the ramp onto {name}"
    if typ == "off ramp":
        return f"Take the exit onto {name}"
    if typ == "fork":
        return f"Keep {side} onto {name}" if side in ("left", "right") else f"Continue onto {name}"
    if mod == "uturn":
        return "Make a U-turn"
    if mod == "straight":
        return f"Continue onto {name}"
    if mod.startswith("slight"):
        return f"Bear {side} onto {name}"
    if mod.startswith("sharp"):
        return f"Make a sharp {side} onto {name}"
    return f"Turn {side} onto {name}"


def _osrm(base_url: str, mode: str, a: tuple[float, float], b: tuple[float, float], dest_name: str) -> Route:
    url = (f"{base_url}/route/v1/driving/{a[1]:.6f},{a[0]:.6f};{b[1]:.6f},{b[0]:.6f}"
           "?overview=full&geometries=geojson&steps=true")
    req = urllib.request.Request(url, headers={"User-Agent": "UNT-Smart-Parking-CSCE3444/1.0"})
    with urllib.request.urlopen(req, timeout=6, context=_ssl_context()) as resp:  # noqa: S310 - URL from config
        data = json.loads(resp.read())
    if data.get("code") != "Ok" or not data.get("routes"):
        raise RuntimeError(data.get("message") or data.get("code") or "no route")
    r = data["routes"][0]
    coords = [[round(lat, 6), round(lng, 6)] for lng, lat in r["geometry"]["coordinates"]]
    maneuvers = []
    along = 0.0
    for leg in r["legs"]:
        for st in leg["steps"]:
            m = st["maneuver"]
            typ = m.get("type", "turn")
            if typ == "arrive" and leg is not r["legs"][-1]:
                continue
            maneuvers.append({
                "type": "arrive" if typ == "arrive" else ("depart" if typ == "depart" else
                                                         ("continue" if (m.get("modifier") or "straight") == "straight" else "turn")),
                "modifier": m.get("modifier"),
                "text": _osrm_text(st, mode, dest_name),
                "lat": round(m["location"][1], 6), "lng": round(m["location"][0], 6),
                "distance_m": round(st.get("distance", 0)), "along_m": round(along),
            })
            along += st.get("distance", 0)
    duration = r["duration"] / 60 + (1.0 if mode == "drive" else 0.0)
    return Route(mode, r["distance"], duration, coords, steps_from_maneuvers(maneuvers), "osrm", maneuvers)


# ---- router -----------------------------------------------------------------------------------------
class Router:
    def __init__(self, provider: str = "auto", osrm_url: str = "", osrm_foot_url: str = "",
                 osm_path: Path | None = None, online: bool = True) -> None:
        self.provider = provider if provider in ("auto", "osm", "osrm", "simple") else "auto"
        self.osrm_url = osrm_url.rstrip("/")
        self.osrm_foot_url = (osrm_foot_url or osrm_url).rstrip("/")
        self.online = online and bool(self.osrm_url)
        self.osm_path = osm_path
        self.network: OsmNetwork | None = None
        self.status = "estimate only"
        self._online_failed_at = 0.0
        self._cache: OrderedDict[tuple, dict[str, Any]] = OrderedDict()
        self._lock = threading.Lock()
        if self.provider != "simple":
            self.load_network()

    def load_network(self) -> bool:
        if self.osm_path is None:
            return False
        try:
            self.network = load_network(self.osm_path)
        except Exception as e:  # noqa: BLE001 - a broken file must not stop the API
            self.network = None
            self.status = f"street data could not be read ({type(e).__name__})"
            return False
        with self._lock:
            self._cache.clear()
        if self.network:
            self.status = "ready"
        return self.network is not None

    def info(self) -> dict[str, Any]:
        return {
            "provider": self.provider,
            "status": self.status,
            "offline_streets": self.network.stats() if self.network else None,
            "online_fallback": self.online,
        }

    # -- one route with steps -----------------------------------------------------------------------
    def _try_online(self, mode: str, origin, dest, dest_name: str) -> Route | None:
        if not self.online or time.time() - self._online_failed_at < ONLINE_BACKOFF_S:
            return None
        try:
            return _osrm(self.osrm_url if mode == "drive" else self.osrm_foot_url, mode, origin, dest, dest_name)
        except Exception:  # noqa: BLE001 - network failures fall back to the next provider
            self._online_failed_at = time.time()
            return None

    def _try_offline(self, mode: str, origin, dest, accessible: bool, dest_name: str) -> Route | None:
        if self.network is None:
            return None
        r = self.network.route(mode, origin, dest, accessible, dest_name)
        if r is None:
            return None
        return Route(mode, r["distance_m"], r["duration_min"], r["polyline"], steps_from_maneuvers(r["maneuvers"]),
                     "osm", r["maneuvers"])

    def route(self, mode: str, origin: tuple[float, float], dest: tuple[float, float],
              accessible: bool = False, dest_name: str = "destination") -> Route:
        key = (mode, round(origin[0], 5), round(origin[1], 5), round(dest[0], 5), round(dest[1], 5),
               accessible, dest_name)
        with self._lock:
            hit = self._cache.get(key)
            if hit is not None:
                self._cache.move_to_end(key)
                return Route(**hit)
        route = None
        if self.provider in ("auto", "osm"):
            route = self._try_offline(mode, origin, dest, accessible, dest_name)
        if route is None and self.provider in ("auto", "osrm") and not (accessible and mode == "walk"):
            # online foot routing knows nothing about wheelchairs, so accessible walks stay offline/estimated
            route = self._try_online(mode, origin, dest, dest_name)
        if route is None and self.provider == "osrm":
            route = self._try_offline(mode, origin, dest, accessible, dest_name)
        if route is None:
            route = _simple(mode, origin, dest, accessible, dest_name)
        with self._lock:
            self._cache[key] = asdict(route)
            if len(self._cache) > 256:
                self._cache.popitem(last=False)
        return route

    # -- fast estimates for ranking many lots (no network calls) ------------------------------------
    def estimate_minutes(self, mode: str, origin: tuple[float, float], dest: tuple[float, float],
                         accessible: bool = False) -> float:
        return self.estimate_many(mode, origin, [dest], accessible)[0]

    def estimate_many(self, mode: str, origin: tuple[float, float], dests: list[tuple[float, float]],
                      accessible: bool = False) -> list[float]:
        found: list[float | None] = [None] * len(dests)
        if self.network is not None and self.provider in ("auto", "osm", "osrm"):
            found = self.network.minutes_to_many(mode, origin, dests, accessible)
        return [f if f is not None else _simple(mode, origin, d, accessible, "").duration_min
                for f, d in zip(found, dests)]


def best_entrance(building_id: str, origin: tuple[float, float], accessible: bool) -> dict[str, Any]:
    """Nearest entrance to origin; accessible entrances only when accessible=True (FR-21, FR-23)."""
    b = BUILDINGS_BY_ID[building_id]
    candidates = [e for e in b["entrances"] if e["accessible"]] if accessible else b["entrances"]
    if not candidates:
        candidates = b["entrances"]
    return min(candidates, key=lambda e: haversine_m(origin[0], origin[1], e["lat"], e["lng"]))


__all__ = ["Route", "Router", "best_entrance", "build_maneuvers", "PROVIDER_LABELS"]
