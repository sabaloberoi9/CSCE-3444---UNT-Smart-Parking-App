"""Street and footpath routing, turn-by-turn instructions and GPS-ready route data (FR-8, FR-9, FR-21, FR-23).

Uses a small hand-made OpenStreetMap sample (a 3 x 3 street grid with a one-way avenue, a footpath with
stairs, a parking aisle and a detached footpath) in the same Overpass format the real download uses.
If data/osm_network.json has been downloaded, the last tests also check real routes on campus.
"""

from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from app.campus import BUILDINGS_BY_ID, LOTS_BY_ID
from app.services.geo import haversine_m
from app.services.osm_router import OsmNetwork, fmt_distance, load_network
from app.services.routing import Router
from simulation.fetch_osm import compact

STREETS = {"Oak Street": 33.2120, "Hickory Street": 33.2100, "Mulberry Street": 33.2080}   # east-west
AVENUES = {"Avenue A": -97.1500, "Avenue B": -97.1480, "Avenue C": -97.1460}               # north-south
BBOX = (33.20, -97.16, 33.22, -97.14)


def sample_overpass() -> dict:
    nodes: dict[tuple[float, float], int] = {}
    elements: list[dict] = []

    def node(lat: float, lng: float) -> int:
        key = (round(lat, 6), round(lng, 6))
        if key not in nodes:
            nodes[key] = 1000 + len(nodes)
            elements.append({"type": "node", "id": nodes[key], "lat": key[0], "lon": key[1]})
        return nodes[key]

    ways = []
    lats = sorted(STREETS.values())
    lngs = sorted(AVENUES.values())
    for name, lat in STREETS.items():  # west -> east, with a node between intersections
        pts = []
        for i, lng in enumerate(lngs):
            pts.append(node(lat, lng))
            if i + 1 < len(lngs):
                pts.append(node(lat, (lng + lngs[i + 1]) / 2))
        ways.append({"type": "way", "id": len(ways) + 1, "nodes": pts,
                     "tags": {"highway": "residential", "name": name, "maxspeed": "25 mph"}})
    for name, lng in AVENUES.items():  # south -> north
        pts = []
        for i, lat in enumerate(lats):
            pts.append(node(lat, lng))
            if i + 1 < len(lats):
                pts.append(node((lat + lats[i + 1]) / 2, lng))
        tags = {"highway": "tertiary", "name": name}
        if name == "Avenue B":
            tags["oneway"] = "yes"  # northbound only
        ways.append({"type": "way", "id": len(ways) + 1, "nodes": pts, "tags": tags})
    # footpath from Hickory/A diagonally to a landing, then stairs up to Oak/B
    landing = node(33.2110, -97.1490)
    ways.append({"type": "way", "id": 50, "nodes": [node(33.2100, -97.1500), landing],
                 "tags": {"highway": "footway"}})
    ways.append({"type": "way", "id": 51, "nodes": [landing, node(33.2120, -97.1480)],
                 "tags": {"highway": "steps"}})
    # parking aisle east of Avenue C
    ways.append({"type": "way", "id": 60, "nodes": [node(33.2100, -97.1460), node(33.2100, -97.1440)],
                 "tags": {"highway": "service", "service": "parking_aisle"}})
    # a footpath that touches nothing else (must never be snapped to)
    ways.append({"type": "way", "id": 70, "nodes": [node(33.2135, -97.1400), node(33.2137, -97.1400)],
                 "tags": {"highway": "footway", "name": "Lonely Path"}})
    # a way we don't route on, and a tag we don't keep
    ways.append({"type": "way", "id": 80, "nodes": [node(33.2050, -97.1500), node(33.2060, -97.1500)],
                 "tags": {"highway": "construction", "name": "Closed"}})
    ways[0]["tags"]["created_by"] = "test"
    elements.extend(ways)
    elements.append({"type": "node", "id": 9999, "lat": 33.0, "lon": -97.0})  # unused node
    return {"elements": elements}


def sample_network() -> OsmNetwork:
    return OsmNetwork(compact(sample_overpass(), BBOX))


MULBERRY_A = (33.2080, -97.1500)
HICKORY_A = (33.2100, -97.1500)
OAK_B = (33.2120, -97.1480)
MULBERRY_B = (33.2080, -97.1480)
ON_C = (33.2090, -97.1460)


class CompactTest(unittest.TestCase):
    def test_compact_keeps_routable_ways_and_needed_nodes(self):
        data = compact(sample_overpass(), BBOX)
        names = {w["tags"].get("name") for w in data["ways"]}
        self.assertNotIn("Closed", names)                      # construction dropped
        self.assertNotIn(9999, data["node_ids"])               # unused node dropped
        self.assertNotIn("created_by", data["ways"][0]["tags"])
        self.assertEqual(len(data["node_ids"]), len(data["lat"]))
        self.assertIn("OpenStreetMap", data["source"])


class OsmRoutingTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.net = sample_network()

    def on_grid(self, p):
        return any(abs(p[0] - lat) < 1e-6 for lat in STREETS.values()) or \
            any(abs(p[1] - lng) < 1e-6 for lng in AVENUES.values())

    def test_drive_route_follows_streets_with_turns(self):  # FR-8
        r = self.net.route("drive", MULBERRY_A, ON_C, False, "Lot 5")
        self.assertIsNotNone(r)
        self.assertEqual(r["provider"], "osm")
        self.assertTrue(all(self.on_grid(p) for p in r["polyline"]))
        texts = [m["text"] for m in r["maneuvers"]]
        self.assertEqual(texts[0], "Head east on Mulberry Street")
        self.assertIn("Turn left onto Avenue C", texts)
        self.assertTrue(texts[-1].startswith("Arrive at Lot 5"))
        alongs = [m["along_m"] for m in r["maneuvers"]]
        self.assertEqual(alongs, sorted(alongs))
        self.assertAlmostEqual(r["distance_m"], 372 + 111, delta=15)

    def test_one_way_street_is_respected_when_driving_but_not_walking(self):  # FR-8, FR-9
        drive = self.net.route("drive", OAK_B, MULBERRY_B, False, "x")
        walk = self.net.route("walk", OAK_B, MULBERRY_B, False, "x")
        self.assertGreater(drive["distance_m"], 700)              # has to go around via A or C
        self.assertAlmostEqual(walk["distance_m"], 444, delta=15)  # walks straight down Avenue B

    def test_accessible_walk_avoids_stairs(self):  # FR-23
        normal = self.net.route("walk", HICKORY_A, OAK_B, False, "GAB")
        acc = self.net.route("walk", HICKORY_A, OAK_B, True, "GAB")
        self.assertTrue(any("stairs" in m["text"] for m in normal["maneuvers"]))
        self.assertFalse(any("stairs" in m["text"] for m in acc["maneuvers"]))
        self.assertGreater(acc["distance_m"], normal["distance_m"] + 50)
        self.assertGreater(acc["duration_min"], normal["duration_min"])

    def test_walking_speed_and_units(self):
        r = self.net.route("walk", MULBERRY_A, MULBERRY_B, False, "x")
        self.assertAlmostEqual(r["duration_min"], r["distance_m"] / 80, delta=0.3)  # 80 m per minute
        self.assertEqual(fmt_distance(100), "330 ft")
        self.assertEqual(fmt_distance(1609.344), "1.0 mi")

    def test_detached_paths_and_far_points_are_not_used(self):
        self.assertIsNone(self.net.route("walk", (33.2136, -97.1400), HICKORY_A, False, "x"))
        self.assertIsNone(self.net.route("walk", (33.30, -97.00), HICKORY_A, False, "x"))

    def test_off_network_start_gets_a_connector(self):  # e.g. GPS in the middle of a parking lot
        start = (33.2103, -97.1445)
        r = self.net.route("drive", start, MULBERRY_A, False, "x")
        self.assertEqual(r["polyline"][0], [round(start[0], 6), round(start[1], 6)])
        self.assertIn("parking aisle", r["maneuvers"][0]["text"])

    def test_many_estimates_match_full_routes(self):  # used to rank lots quickly (FR-6)
        dests = [ON_C, OAK_B, MULBERRY_B]
        many = self.net.minutes_to_many("drive", MULBERRY_A, dests, False)
        for d, m in zip(dests, many):
            single = self.net.route("drive", MULBERRY_A, d, False, "x")["duration_min"]
            self.assertAlmostEqual(m, single, delta=max(0.25, single * 0.08))


class RouterProviderTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp()) / "osm_network.json"
        cls.tmp.write_text(json.dumps(compact(sample_overpass(), BBOX)))

    def test_offline_streets_first_then_estimate(self):
        router = Router("auto", "", "", self.tmp, online=False)
        self.assertEqual(router.route("walk", HICKORY_A, OAK_B, False, "GAB").provider, "osm")
        far = router.route("drive", (32.78, -96.80), OAK_B, False, "GAB")  # starts in Dallas, no internet
        self.assertEqual(far.provider, "estimate")
        self.assertGreater(far.duration_min, 30)
        self.assertEqual(far.maneuvers[-1]["type"], "arrive")

    def test_simple_provider_still_has_maneuvers(self):
        r = Router("simple").route("walk", HICKORY_A, OAK_B, True, "GAB").to_dict()
        self.assertEqual(r["provider"], "estimate")
        self.assertEqual(r["maneuvers"][-1]["type"], "arrive")
        self.assertTrue(r["steps"])

    def test_cache_returns_same_route(self):
        router = Router("auto", "", "", self.tmp, online=False)
        a = router.route("drive", MULBERRY_A, ON_C, False, "x").to_dict()
        b = router.route("drive", MULBERRY_A, ON_C, False, "x").to_dict()
        self.assertEqual(a, b)

    def test_service_directions_include_destination_for_rerouting(self):  # FR-8, FR-9
        from tests.test_services import make_service

        svc = make_service()
        svc.router = Router("osm", "", "", self.tmp, online=False)
        r = svc.directions("walk", HICKORY_A, "point", None, dest_point=OAK_B, dest_name="Oak & B")
        self.assertEqual(r["provider"], "osm")
        self.assertEqual(r["destination"]["name"], "Oak & B")
        self.assertIn("maneuvers", r)
        self.assertTrue(r["provider_label"])


REAL = Path(__file__).resolve().parents[1] / "data" / "osm_network.json"


@unittest.skipUnless(REAL.exists(), "data/osm_network.json not downloaded (run python -m simulation.fetch_osm)")
class RealCampusNetworkTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.net = load_network(REAL)

    def test_walk_between_buildings_on_real_paths(self):
        gab, willis = BUILDINGS_BY_ID["gab"], BUILDINGS_BY_ID["willis"]
        r = self.net.route("walk", (gab["lat"], gab["lng"]), (willis["lat"], willis["lng"]), False, "Willis")
        self.assertIsNotNone(r)
        straight = haversine_m(gab["lat"], gab["lng"], willis["lat"], willis["lng"])
        self.assertLess(r["distance_m"], straight * 2.2)
        self.assertLess(r["duration_min"], 15)

    def test_drive_from_south_denton_to_welch_lot(self):
        welch = LOTS_BY_ID["welch_lot"]
        r = self.net.route("drive", (33.185, -97.115), (welch["lat"], welch["lng"]), False, "Welch")
        self.assertIsNotNone(r)
        self.assertGreater(len(r["maneuvers"]), 3)
        self.assertLess(r["duration_min"], 25)


if __name__ == "__main__":
    unittest.main()
