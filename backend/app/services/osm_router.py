"""Offline street and footpath routing on OpenStreetMap data (FR-8, FR-9, FR-21, FR-23, TR-13 .. TR-18).

simulation/fetch_osm.py downloads every road, sidewalk, footpath and stair in the Denton / UNT area once
(© OpenStreetMap contributors, ODbL) into data/osm_network.json. This module turns that file into three
graphs and finds routes on them with A* search:

  drive            roads a car can use; respects one-way streets; speeds from maxspeed or road type
  walk             sidewalks, footpaths, plazas, stairs and quiet streets (no freeways)
  walk_accessible  the walk graph without stairs or ways tagged wheelchair=no, rough surfaces penalized

Routes come back with a polyline, distance, duration and turn-by-turn maneuvers ("Turn left onto
W Highland St", "Arrive at General Academic Building - West Entrance, on your left") that the app follows
live with GPS.
"""

from __future__ import annotations

import heapq
import json
import math
import threading
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

EARTH_R = 6371000.0

# ---- which ways belong to which graph -------------------------------------------------------------
DRIVE_SPEED_KMH = {
    "motorway": 105, "motorway_link": 60, "trunk": 90, "trunk_link": 50, "primary": 65, "primary_link": 45,
    "secondary": 55, "secondary_link": 40, "tertiary": 50, "tertiary_link": 35, "unclassified": 40,
    "residential": 40, "living_street": 15, "service": 20, "road": 30,
}
SERVICE_SPEED_KMH = {"parking_aisle": 12, "driveway": 12, "alley": 15, "drive-through": 10}
NO_WALK = {"motorway", "motorway_link", "trunk", "trunk_link"}
NOT_ROADS = {"proposed", "construction", "abandoned", "razed", "platform", "raceway", "bus_guideway",
             "elevator", "corridor", "bus_stop", "escape", "emergency_bay", "rest_area", "services"}
# preference for walking (cost multiplier; reported time is not affected)
WALK_PREF = {"footway": 1.0, "pedestrian": 1.0, "path": 1.05, "steps": 1.0, "living_street": 1.0,
             "cycleway": 1.15, "track": 1.3, "service": 1.15, "residential": 1.1, "unclassified": 1.15,
             "tertiary": 1.25, "tertiary_link": 1.25, "secondary": 1.35, "secondary_link": 1.35,
             "primary": 1.45, "primary_link": 1.45, "road": 1.2}
ROUGH = {"gravel", "unpaved", "dirt", "grass", "ground", "sand", "mud", "pebblestone", "woodchips", "fine_gravel"}
WALK_MPS = 80.0 / 60          # 80 m per minute
WALK_ACCESSIBLE_MPS = 65.0 / 60
STEPS_SLOWDOWN = 1.6
DRIVE_DELAY_FACTOR = 1.12     # traffic signals, stop signs
PARK_AND_TURN_IN_S = 60.0     # finding the entrance and a space
OFFROAD_DRIVE_MPS = 10 / 3.6  # crossing a parking lot to the snapped road
SNAP_LIMIT_M = {"drive": 1500.0, "walk": 400.0, "walk_accessible": 400.0}

YES = {"yes", "true", "1", "designated", "permissive", "destination"}
NO = {"no", "private_no"}


def haversine_m(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dp, dl = p2 - p1, math.radians(lng2 - lng1)
    a = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_R * math.asin(min(1.0, math.sqrt(a)))


def bearing_deg(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lng2 - lng1)
    x = math.sin(dl) * math.cos(p2)
    y = math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl)
    return (math.degrees(math.atan2(x, y)) + 360) % 360


COMPASS = ["north", "northeast", "east", "southeast", "south", "southwest", "west", "northwest"]


def compass_word(b: float) -> str:
    return COMPASS[int(((b % 360) + 22.5) // 45) % 8]


def fmt_distance(m: float) -> str:
    """US-style distances: feet under ~0.1 mile, then miles."""
    if m < 161:
        ft = m * 3.28084
        return f"{max(10, int(round(ft / 10.0)) * 10)} ft"
    mi = m / 1609.344
    return f"{mi:.1f} mi" if mi < 10 else f"{mi:.0f} mi"


def parse_maxspeed(v: str | None) -> float | None:
    """'35 mph' -> 56.3 km/h, '50' -> 50 km/h."""
    if not v:
        return None
    v = v.strip().lower()
    try:
        if v.endswith("mph"):
            return float(v[:-3].strip()) * 1.609344
        return float(v.split()[0])
    except ValueError:
        return None


# ---- graph ---------------------------------------------------------------------------------------
@dataclass
class Graph:
    name: str
    lat: list[float] = field(default_factory=list)
    lng: list[float] = field(default_factory=list)
    index: dict[int, int] = field(default_factory=dict)            # OSM node id -> graph index
    adj: list[list[tuple[int, float, float, int]]] = field(default_factory=list)  # (to, cost, seconds, way)
    segs: list[tuple[int, int, int, bool, bool, float, float]] = field(default_factory=list)
    # segs: (u, v, way, u->v allowed, v->u allowed, seconds u->v, cost multiplier)
    grid: dict[tuple[int, int], list[int]] = field(default_factory=dict)
    max_mps: float = 1.0                                           # for the A* heuristic
    snappable: list[bool] = field(default_factory=list)

    CELL = 0.002  # grid cell in degrees (~200 m)

    def node(self, osm_id: int, lat: float, lng: float) -> int:
        i = self.index.get(osm_id)
        if i is None:
            i = len(self.lat)
            self.index[osm_id] = i
            self.lat.append(lat)
            self.lng.append(lng)
            self.adj.append([])
        return i

    def add(self, u: int, v: int, way: int, fwd: bool, bwd: bool, mps: float, pref: float) -> None:
        length = haversine_m(self.lat[u], self.lng[u], self.lat[v], self.lng[v])
        secs = length / mps
        if fwd:
            self.adj[u].append((v, secs * pref, secs, way))
        if bwd:
            self.adj[v].append((u, secs * pref, secs, way))
        self.segs.append((u, v, way, fwd, bwd, secs, pref))
        self.max_mps = max(self.max_mps, mps)

    def finish(self) -> None:
        """Keep only the biggest connected piece for snapping, and build the spatial grid."""
        parent = list(range(len(self.lat)))

        def find(x: int) -> int:
            while parent[x] != x:
                parent[x] = parent[parent[x]]
                x = parent[x]
            return x

        for u, v, *_ in self.segs:
            ru, rv = find(u), find(v)
            if ru != rv:
                parent[ru] = rv
        sizes: dict[int, int] = {}
        for i in range(len(parent)):
            r = find(i)
            sizes[r] = sizes.get(r, 0) + 1
        main = max(sizes, key=sizes.get) if sizes else -1
        self.snappable = [find(u) == main for u, *_ in self.segs]
        c = self.CELL
        for si, (u, v, *_rest) in enumerate(self.segs):
            if not self.snappable[si]:
                continue
            x0, x1 = sorted((int(self.lng[u] // c), int(self.lng[v] // c)))
            y0, y1 = sorted((int(self.lat[u] // c), int(self.lat[v] // c)))
            for x in range(x0, x1 + 1):
                for y in range(y0, y1 + 1):
                    self.grid.setdefault((x, y), []).append(si)

    @property
    def nodes(self) -> int:
        return len(self.lat)

    # -- snapping ------------------------------------------------------------------------------
    def snap(self, lat: float, lng: float, limit_m: float) -> tuple[int, float, float, tuple[float, float]] | None:
        """Nearest point on the network: (segment, t along u->v, distance m, point)."""
        c = self.CELL
        cx, cy = int(lng // c), int(lat // c)
        kx = math.cos(math.radians(lat))
        best: tuple[int, float, float, tuple[float, float]] | None = None
        max_ring = int(limit_m / (c * 111_000 * kx)) + 2
        for ring in range(0, max_ring + 1):
            cells = [(cx + dx, cy + dy) for dx in range(-ring, ring + 1) for dy in range(-ring, ring + 1)
                     if max(abs(dx), abs(dy)) == ring]
            for cell in cells:
                for si in self.grid.get(cell, ()):
                    u, v = self.segs[si][0], self.segs[si][1]
                    ax, ay = (self.lng[u] - lng) * kx, self.lat[u] - lat
                    bx, by = (self.lng[v] - lng) * kx, self.lat[v] - lat
                    dx, dy = bx - ax, by - ay
                    L2 = dx * dx + dy * dy
                    t = 0.0 if L2 == 0 else max(0.0, min(1.0, -(ax * dx + ay * dy) / L2))
                    px, py = ax + t * dx, ay + t * dy
                    d = math.hypot(px, py) * 111_195
                    if best is None or d < best[2]:
                        plat = self.lat[u] + t * (self.lat[v] - self.lat[u])
                        plng = self.lng[u] + t * (self.lng[v] - self.lng[u])
                        best = (si, t, d, (plat, plng))
            # anything in a further ring is at least ring * cell away
            if best is not None and best[2] < ring * c * 111_000 * kx:
                break
        if best is None or best[2] > limit_m:
            return None
        return best

    # -- search ----------------------------------------------------------------------------------
    def _virtual_out(self, snap: tuple[int, float, float, tuple[float, float]]) -> list[tuple[int, float, float]]:
        si, t, *_ = snap
        u, v, _w, fwd, bwd, secs, pref = self.segs[si]
        out = []
        if fwd:
            out.append((v, (1 - t) * secs * pref, (1 - t) * secs))
        if bwd:
            out.append((u, t * secs * pref, t * secs))
        return out

    def _virtual_in(self, snap: tuple[int, float, float, tuple[float, float]]) -> dict[int, tuple[float, float]]:
        si, t, *_ = snap
        u, v, _w, fwd, bwd, secs, pref = self.segs[si]
        out = {}
        if fwd:
            out[u] = (t * secs * pref, t * secs)
        if bwd:
            out[v] = ((1 - t) * secs * pref, (1 - t) * secs)
        return out

    def shortest(self, a: tuple[int, float, float, tuple[float, float]],
                 b: tuple[int, float, float, tuple[float, float]]) -> tuple[list[int], float] | None:
        """A* from snap a to snap b. Returns (graph node path, seconds) or None. Path excludes the snapped ends."""
        # Same segment, moving in an allowed direction: no graph nodes needed
        direct = None
        if a[0] == b[0]:
            u, v, _w, fwd, bwd, secs, pref = self.segs[a[0]]
            if fwd and b[1] >= a[1]:
                direct = ((b[1] - a[1]) * secs * pref, (b[1] - a[1]) * secs)
            elif bwd and b[1] <= a[1]:
                direct = ((a[1] - b[1]) * secs * pref, (a[1] - b[1]) * secs)
        tlat, tlng = b[3]
        hscale = 110_000 / self.max_mps  # metres per degree (slightly low -> admissible) / fastest speed
        kx = math.cos(math.radians(tlat))
        lat, lng = self.lat, self.lng

        def h(i: int) -> float:
            return math.hypot((lng[i] - tlng) * kx, lat[i] - tlat) * hscale

        ends = self._virtual_in(b)
        dist: dict[int, float] = {}
        secs_to: dict[int, float] = {}
        prev: dict[int, int] = {}
        heap: list[tuple[float, float, int]] = []
        for v, cost, s in self._virtual_out(a):
            if cost < dist.get(v, math.inf):
                dist[v], secs_to[v], prev[v] = cost, s, -1
                heapq.heappush(heap, (cost + h(v), cost, v))
        best_last: int | None  # None = the direct same-segment route is best
        if direct:
            best_cost, best_secs, best_last = direct[0], direct[1], None
        else:
            best_cost, best_secs, best_last = math.inf, math.inf, -2
        settled: set[int] = set()
        while heap:
            f, g, x = heapq.heappop(heap)
            if f >= best_cost:
                break
            if x in settled or g > dist.get(x, math.inf):
                continue
            settled.add(x)
            if x in ends:
                c, s = ends[x]
                if g + c < best_cost:
                    best_cost, best_secs, best_last = g + c, secs_to[x] + s, x
            for y, cost, s, _w in self.adj[x]:
                ng = g + cost
                if ng < dist.get(y, math.inf):
                    dist[y], secs_to[y], prev[y] = ng, secs_to[x] + s, x
                    heapq.heappush(heap, (ng + h(y), ng, y))
        if best_cost == math.inf:
            return None
        if best_last is None:  # direct along one segment
            return [], best_secs
        path = [best_last]
        while prev[path[-1]] != -1:
            path.append(prev[path[-1]])
        path.reverse()
        return path, best_secs

    def costs_to_many(self, a: tuple[int, float, float, tuple[float, float]],
                      targets: list[tuple[int, float, float, tuple[float, float]] | None],
                      max_seconds: float = 3 * 3600) -> list[float | None]:
        """Dijkstra from one snap to many snaps (seconds), for ranking lots quickly."""
        need: dict[int, list[tuple[int, float]]] = {}
        result: list[float | None] = [None] * len(targets)
        for ti, tgt in enumerate(targets):
            if tgt is None:
                continue
            if tgt[0] == a[0]:
                result[ti] = abs(tgt[1] - a[1]) * self.segs[a[0]][5]
            for node, (_c, s) in self._virtual_in(tgt).items():
                need.setdefault(node, []).append((ti, s))
        remaining = set(need)
        secs: dict[int, float] = {}
        heap: list[tuple[float, int]] = []
        for v, _cost, s in self._virtual_out(a):
            if s < secs.get(v, math.inf):
                secs[v] = s
                heapq.heappush(heap, (s, v))
        done: set[int] = set()
        while heap and remaining:
            g, x = heapq.heappop(heap)
            if x in done:
                continue
            done.add(x)
            if g > max_seconds:
                break
            if x in need:
                remaining.discard(x)
                for ti, s in need[x]:
                    if result[ti] is None or g + s < result[ti]:
                        result[ti] = g + s
            for y, _cost, s, _w in self.adj[x]:
                ng = g + s
                if ng < secs.get(y, math.inf):
                    secs[y] = ng
                    heapq.heappush(heap, (ng, y))
        return result


# ---- way labels for instructions -------------------------------------------------------------------
def way_label(tags: dict[str, str]) -> str:
    name = tags.get("name") or tags.get("ref")
    if name:
        return name
    hw = tags.get("highway", "")
    if hw == "footway":
        fw = tags.get("footway")
        return {"sidewalk": "the sidewalk", "crossing": "the crosswalk"}.get(fw or "", "the walkway")
    if hw == "steps":
        return "the stairs"
    if hw in ("path", "pedestrian", "cycleway", "track", "bridleway"):
        return {"pedestrian": "the pedestrian mall", "cycleway": "the bike path"}.get(hw, "the path")
    if hw == "service":
        return {"parking_aisle": "the parking aisle", "driveway": "the driveway", "alley": "the alley"}.get(
            tags.get("service", ""), "the service road")
    if hw in ("residential", "unclassified", "living_street"):
        return "the street"
    return "the road"


# ---- network -----------------------------------------------------------------------------------------
class OsmNetwork:
    """The three routing graphs built from data/osm_network.json."""

    def __init__(self, data: dict[str, Any]) -> None:
        self.source = data.get("source", "OpenStreetMap")
        self.fetched_at = data.get("fetched_at")
        self.bbox = data.get("bbox")
        ids, lats, lngs = data["node_ids"], data["lat"], data["lng"]
        coord = {i: (la, ln) for i, la, ln in zip(ids, lats, lngs)}
        self.labels: list[str] = []
        self.kinds: list[str] = []
        self.drive_mps: dict[int, float] = {}
        self.drive = Graph("drive")
        self.walk = Graph("walk")
        self.walk_acc = Graph("walk_accessible")
        for w in data["ways"]:
            tags = w.get("tags", {})
            hw = tags.get("highway")
            if not hw or hw in NOT_ROADS:
                continue
            nodes = [n for n in w["nodes"] if n in coord]
            if len(nodes) < 2:
                continue
            way = len(self.labels)
            self.labels.append(way_label(tags))
            self.kinds.append(hw)
            self._add_drive(way, hw, tags, nodes, coord)
            self._add_walk(way, hw, tags, nodes, coord)
        for g in (self.drive, self.walk, self.walk_acc):
            g.finish()

    # -- graph rules ------------------------------------------------------------------------------
    def _add_drive(self, way: int, hw: str, tags: dict[str, str], nodes: list[int], coord: dict) -> None:
        if hw not in DRIVE_SPEED_KMH:
            return
        access = tags.get("access", "")
        mv = tags.get("motor_vehicle", tags.get("vehicle", tags.get("motorcar", "")))
        if mv == "no" or (access == "no" and mv not in YES):
            return
        if tags.get("service") in ("emergency_access",):
            return
        if tags.get("area") == "yes":
            return
        kmh = parse_maxspeed(tags.get("maxspeed")) or SERVICE_SPEED_KMH.get(tags.get("service", ""), None) \
            or DRIVE_SPEED_KMH[hw]
        mps = max(kmh, 5) / 3.6
        self.drive_mps[way] = mps
        pref = 3.0 if access in ("private",) and mv not in YES else 1.0  # campus-only drives: last resort
        oneway = tags.get("oneway", "")
        fwd = bwd = True
        if oneway in ("yes", "true", "1") or tags.get("junction") in ("roundabout", "circular") \
                or (hw in ("motorway", "motorway_link") and oneway != "no"):
            bwd = False
        elif oneway == "-1":
            fwd = False
        elif oneway == "reversible":
            return
        g = self.drive
        idx = [g.node(n, *coord[n]) for n in nodes]
        for u, v in zip(idx, idx[1:]):
            g.add(u, v, way, fwd, bwd, mps, pref)

    def _add_walk(self, way: int, hw: str, tags: dict[str, str], nodes: list[int], coord: dict) -> None:
        foot = tags.get("foot", "")
        if foot == "no" or (tags.get("access") in ("no", "private") and foot not in YES):
            return
        if hw in NO_WALK and foot not in YES:
            return
        if tags.get("sidewalk") == "no" and hw in ("primary", "secondary") and foot not in YES:
            return
        pref = WALK_PREF.get(hw, 1.2)
        idx = [self.walk.node(n, *coord[n]) for n in nodes]
        slow = STEPS_SLOWDOWN if hw == "steps" else 1.0
        for u, v in zip(idx, idx[1:]):
            self.walk.add(u, v, way, True, True, WALK_MPS / slow, pref)
        # accessible graph: no stairs, nothing tagged wheelchair=no, rough surfaces strongly discouraged
        if hw == "steps" or tags.get("wheelchair") == "no":
            return
        acc_pref = pref * (4.0 if tags.get("surface") in ROUGH else 1.0)
        incline = tags.get("incline", "").rstrip("%")
        try:
            if abs(float(incline)) > 8:
                acc_pref *= 3.0
        except ValueError:
            pass
        idx2 = [self.walk_acc.node(n, *coord[n]) for n in nodes]
        for u, v in zip(idx2, idx2[1:]):
            self.walk_acc.add(u, v, way, True, True, WALK_ACCESSIBLE_MPS, acc_pref)

    def graph(self, mode: str, accessible: bool) -> Graph:
        if mode == "drive":
            return self.drive
        return self.walk_acc if accessible else self.walk

    def stats(self) -> dict[str, Any]:
        return {"source": self.source, "fetched_at": self.fetched_at, "bbox": self.bbox,
                "drive_nodes": self.drive.nodes, "walk_nodes": self.walk.nodes, "ways": len(self.labels)}

    # -- routing ------------------------------------------------------------------------------------
    def route(self, mode: str, origin: tuple[float, float], dest: tuple[float, float], accessible: bool,
              dest_name: str) -> dict[str, Any] | None:
        gkey = "drive" if mode == "drive" else ("walk_accessible" if accessible else "walk")
        g = self.graph(mode, accessible)
        a = g.snap(origin[0], origin[1], SNAP_LIMIT_M[gkey])
        b = g.snap(dest[0], dest[1], SNAP_LIMIT_M[gkey])
        if a is None or b is None:
            return None
        found = g.shortest(a, b)
        if found is None:
            return None
        path, _secs = found
        # pieces: (from, to, way index or -1 for an off-network connector)
        pts: list[tuple[float, float]] = []
        ways: list[int] = []
        start_way = g.segs[a[0]][2]
        end_way = g.segs[b[0]][2]
        if a[2] > 3:
            pts.append(origin)
            ways.append(-1)
        pts.append(a[3])
        if path:
            ways.append(start_way)
            for i, n in enumerate(path):
                pts.append((g.lat[n], g.lng[n]))
                if i + 1 < len(path):
                    ways.append(self._way_between(g, n, path[i + 1]))
            ways.append(end_way)
        else:
            ways.append(start_way)
        pts.append(b[3])
        if b[2] > 3:
            ways.append(-1)
            pts.append(dest)

        # distance and time per piece
        dist = 0.0
        secs = 0.0
        for (p, q), w in zip(zip(pts, pts[1:]), ways):
            d = haversine_m(p[0], p[1], q[0], q[1])
            dist += d
            if w < 0:
                secs += d / (OFFROAD_DRIVE_MPS if mode == "drive" else (WALK_ACCESSIBLE_MPS if accessible else WALK_MPS))
            else:
                secs += d / self._way_mps(mode, accessible, w)
        if mode == "drive":
            secs = secs * DRIVE_DELAY_FACTOR + PARK_AND_TURN_IN_S
        maneuvers = build_maneuvers(pts, ways, self.labels, mode, dest_name, accessible)
        return {
            "distance_m": dist,
            "duration_min": secs / 60,
            "polyline": [[round(p[0], 6), round(p[1], 6)] for p in pts],
            "maneuvers": maneuvers,
            "provider": "osm",
        }

    def _way_between(self, g: Graph, u: int, v: int) -> int:
        for y, _c, _s, w in g.adj[u]:
            if y == v:
                return w
        for y, _c, _s, w in g.adj[v]:
            if y == u:
                return w
        return -1

    def _way_mps(self, mode: str, accessible: bool, way: int) -> float:
        if mode == "drive":
            return self.drive_mps.get(way, 30 / 3.6)
        base = WALK_ACCESSIBLE_MPS if accessible else WALK_MPS
        return base / STEPS_SLOWDOWN if self.kinds[way] == "steps" else base

    def minutes_to_many(self, mode: str, origin: tuple[float, float], dests: list[tuple[float, float]],
                        accessible: bool) -> list[float | None]:
        gkey = "drive" if mode == "drive" else ("walk_accessible" if accessible else "walk")
        g = self.graph(mode, accessible)
        a = g.snap(origin[0], origin[1], SNAP_LIMIT_M[gkey])
        if a is None:
            return [None] * len(dests)
        snaps = [g.snap(d[0], d[1], SNAP_LIMIT_M[gkey]) for d in dests]
        secs = g.costs_to_many(a, snaps)
        out: list[float | None] = []
        conn_mps = OFFROAD_DRIVE_MPS if mode == "drive" else (WALK_ACCESSIBLE_MPS if accessible else WALK_MPS)
        for s, sn in zip(secs, snaps):
            if s is None or sn is None:
                out.append(None)
                continue
            total = s + (a[2] + sn[2]) / conn_mps
            if mode == "drive":
                total = total * DRIVE_DELAY_FACTOR + PARK_AND_TURN_IN_S
            out.append(total / 60)
        return out


# ---- turn-by-turn instructions -----------------------------------------------------------------------
def _turn(delta: float) -> tuple[str, str]:
    """Signed angle (degrees, + = right) -> (modifier, verb phrase)."""
    a = abs(delta)
    side = "right" if delta > 0 else "left"
    if a < 25:
        return "straight", "Continue"
    if a < 55:
        return f"slight {side}", f"Bear {side}"
    if a < 135:
        return side, f"Turn {side}"
    if a < 170:
        return f"sharp {side}", f"Make a sharp {side}"
    return "uturn", "Make a U-turn"


def _angle(b_in: float, b_out: float) -> float:
    return (b_out - b_in + 540) % 360 - 180


def build_maneuvers(pts: list[tuple[float, float]], ways: list[int], labels: list[str], mode: str,
                    dest_name: str, accessible: bool = False) -> list[dict[str, Any]]:
    """Group the path into instructions: depart, turns where the street/path changes or bends sharply, arrive."""
    pieces = []
    along = 0.0
    for (p, q), w in zip(zip(pts, pts[1:]), ways):
        d = haversine_m(p[0], p[1], q[0], q[1])
        if d < 0.5:
            continue
        pieces.append({"a": p, "b": q, "len": d, "brg": bearing_deg(p[0], p[1], q[0], q[1]), "along": along,
                       "label": labels[w] if w >= 0 else None})
        along += d
    total = along
    if not pieces:
        return [{"type": "arrive", "modifier": None, "text": f"Arrive at {dest_name}", "lat": pts[-1][0],
                 "lng": pts[-1][1], "distance_m": 0, "along_m": 0}]
    # split into groups at label changes and at sharp corners. Off-network connectors (GPS position in a
    # parking lot, a building door set back from the path) join the neighbouring group without
    # changing its direction, so they never create a turn of their own.
    groups: list[dict[str, Any]] = []
    for p in pieces:
        if p["label"] is None:
            if groups:
                groups[-1]["len"] += p["len"]
            else:
                groups.append({"label": None, "start": p["a"], "along": p["along"], "len": p["len"],
                               "first_brg": None, "last_brg": None})
            continue
        if groups and groups[-1]["first_brg"] is None:
            g = groups[-1]
            g.update(label=p["label"], first_brg=p["brg"], last_brg=p["brg"])
            g["len"] += p["len"]
            continue
        if groups:
            g = groups[-1]
            corner = abs(_angle(g["last_brg"], p["brg"]))
            named = not p["label"].startswith("the ")
            sharp = corner >= (60 if named else 50) and g["len"] >= 12
            if p["label"] == g["label"] and not sharp:
                g["len"] += p["len"]
                g["last_brg"] = p["brg"]
                continue
        groups.append({"label": p["label"], "start": p["a"], "along": p["along"], "len": p["len"],
                       "first_brg": p["brg"], "last_brg": p["brg"]})
    if groups and groups[0]["first_brg"] is None:  # only a connector (start and end off the network)
        groups[0].update(label="the road" if mode == "drive" else "the walkway",
                         first_brg=pieces[0]["brg"], last_brg=pieces[-1]["brg"])
    # fold tiny groups (crosswalk stubs, curb cuts) into the previous one
    merged: list[dict[str, Any]] = []
    for g in groups:
        if merged and (g["len"] < 12 or (g["label"] == merged[-1]["label"]
                                          and abs(_angle(merged[-1]["last_brg"], g["first_brg"])) < 25)):
            merged[-1]["len"] += g["len"]
            merged[-1]["last_brg"] = g["last_brg"]
            continue
        merged.append(dict(g))
    if len(merged) > 1 and merged[0]["len"] < 12:  # tiny first group: start on the next one
        nxt = merged[1]
        nxt["start"], nxt["along"], nxt["len"] = merged[0]["start"], 0.0, nxt["len"] + merged[0]["len"]
        merged = merged[1:]

    out: list[dict[str, Any]] = []
    for i, g in enumerate(merged):
        if i == 0:
            text = f"Head {compass_word(g['first_brg'])} on {g['label']}"
            typ, mod = "depart", None
        else:
            delta = _angle(merged[i - 1]["last_brg"], g["first_brg"])
            mod, phrase = _turn(delta)
            prev_label = merged[i - 1]["label"]
            if g["label"] == prev_label:
                text = f"{phrase} to stay on {g['label']}" if mod != "straight" else f"Continue on {g['label']}"
            else:
                text = f"{phrase} onto {g['label']}"
            if mode == "walk" and g["label"] == "the stairs":
                text = f"{phrase} and take the stairs"
            typ = "turn" if mod != "straight" else "continue"
        out.append({"type": typ, "modifier": mod, "text": text, "lat": round(g["start"][0], 6),
                    "lng": round(g["start"][1], 6), "distance_m": round(g["len"]), "along_m": round(g["along"])})
    # where is the destination relative to the direction of travel?
    last = pieces[-1]
    side = ""
    if len(pieces) >= 2 and pieces[-1]["len"] > 4:
        ref = pieces[-2]["brg"]
        d = _angle(ref, last["brg"])
        if 30 <= abs(d) <= 150:
            side = ", on your right" if d > 0 else ", on your left"
    arrive = f"Arrive at {dest_name}{side}"
    out.append({"type": "arrive", "modifier": None, "text": arrive, "lat": round(pts[-1][0], 6),
                "lng": round(pts[-1][1], 6), "distance_m": 0, "along_m": round(total)})
    return out


# ---- loading with a cache (tests and the API share one parsed network) -------------------------------
_CACHE: dict[tuple[str, float], OsmNetwork] = {}
_CACHE_LOCK = threading.Lock()


def load_network(path: Path) -> OsmNetwork | None:
    if not path.exists():
        return None
    key = (str(path.resolve()), path.stat().st_mtime)
    with _CACHE_LOCK:
        if key not in _CACHE:
            _CACHE.clear()
            _CACHE[key] = OsmNetwork(json.loads(path.read_text()))
        return _CACHE[key]
