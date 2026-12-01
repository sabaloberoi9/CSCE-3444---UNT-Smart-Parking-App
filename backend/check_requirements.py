"""End-to-end check of every functional requirement (FR-1 .. FR-29) through the real HTTP API.

Run from the backend folder, with the virtual environment active:
    python check_requirements.py            # uses your trained model and downloaded street data
    python check_requirements.py --online   # also allow online routing for trips outside Denton

It starts the API in-process on a throw-away copy of the database (your demo data is not touched),
logs in as the demo students and the admin, exercises each requirement the way the app does, and
prints PASS / FAIL with what it saw. It exits with status 1 if anything fails.
"""

from __future__ import annotations

import argparse
import os
import shutil
import sys
import tempfile
import traceback
from pathlib import Path
from typing import Any, Callable

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

GAB_ENTRANCE_AREA = (33.2132, -97.1481)
ALEX_HOME = (33.185, -97.115)

RESULTS: list[tuple[str, str, bool, str]] = []


def check(fr: str, title: str) -> Callable:
    def wrap(fn: Callable[[], str]) -> Callable[[], str]:
        CHECKS.append((fr, title, fn))
        return fn
    return wrap


CHECKS: list[tuple[str, str, Callable[[], str]]] = []


def main() -> int:
    ap = argparse.ArgumentParser(description="Check every functional requirement end to end")
    ap.add_argument("--online", action="store_true", help="allow online routing fallback")
    args = ap.parse_args()

    tmp = Path(tempfile.mkdtemp(prefix="unt-parking-check-"))
    os.environ["DB_PATH"] = str(tmp / "check.db")
    os.environ["TICK_SECONDS"] = "3600"
    os.environ["AUTO_PREPARE"] = "false"
    os.environ.setdefault("ROUTING_ONLINE", "true" if args.online else "false")

    from fastapi.testclient import TestClient

    import app.main

    with TestClient(app.main.app) as client:
        api = Api(client)
        define_checks(api)
        meta = client.get("/api/v1/meta").json()
        print(f"UNT Smart Parking & Navigation {meta['version']} · predictions: {meta['prediction_label']} "
              f"({meta['prediction_status']}) · routing: {meta['routing']['status']}\n")
        for fr, title, fn in CHECKS:
            try:
                detail = fn()
                RESULTS.append((fr, title, True, detail))
                print(f"  PASS  {fr:<6} {title}: {detail}")
            except Exception as e:  # noqa: BLE001
                RESULTS.append((fr, title, False, f"{type(e).__name__}: {e}"))
                print(f"  FAIL  {fr:<6} {title}: {type(e).__name__}: {e}")
                if os.getenv("VERBOSE"):
                    traceback.print_exc()
    shutil.rmtree(tmp, ignore_errors=True)
    failed = [r for r in RESULTS if not r[2]]
    print(f"\n{len(RESULTS) - len(failed)} of {len(RESULTS)} checks passed.")
    warnings = []
    if meta["prediction_method"] != "two_stage_model":
        warnings.append("Predictions are using the fallback. Run: python -m simulation.train_model")
    if not meta["routing"].get("offline_streets"):
        warnings.append("No offline street data. Run: python -m simulation.fetch_osm  (needs internet)")
    for w in warnings:
        print(f"  NOTE: {w}")
    return 1 if failed else 0


class Api:
    def __init__(self, client: Any) -> None:
        self.c = client
        self.tokens: dict[str, dict[str, str]] = {}

    def login(self, who: str) -> dict[str, str]:
        if who not in self.tokens:
            r = self.c.post("/api/v1/auth/login", json={"email": f"{who}@demo.local", "password": "demo1234"})
            ok(r.status_code == 200, f"login {who}: {r.status_code}")
            self.tokens[who] = {"Authorization": f"Bearer {r.json()['token']}"}
        return self.tokens[who]

    def get(self, path: str, who: str | None = None, **params: Any) -> Any:
        r = self.c.get("/api/v1" + path, headers=self.login(who) if who else None, params=params)
        ok(r.status_code == 200, f"GET {path} -> {r.status_code} {r.text[:120]}")
        return r.json()

    def send(self, method: str, path: str, who: str | None, body: Any = None, status: int = 200) -> Any:
        r = self.c.request(method, "/api/v1" + path, headers=self.login(who) if who else None, json=body)
        ok(r.status_code == status, f"{method} {path} -> {r.status_code} {r.text[:160]}")
        return r.json() if r.content else None


def ok(cond: bool, msg: str) -> None:
    if not cond:
        raise AssertionError(msg)


def define_checks(api: Api) -> None:  # noqa: C901 - one block per requirement reads best here
    @check("FR-1", "User login")
    def _():
        ok(api.c.get("/api/v1/me").status_code == 401, "profile should need a login")
        api.send("POST", "/auth/login", None, {"email": "alex.commuter@demo.local", "password": "wrong-pass"}, 401)
        reg = api.send("POST", "/auth/register", None, {"name": "Check Student", "email": "check@demo.local",
                                                         "password": "password123", "permit": "commuter"}, 201)
        h = {"Authorization": f"Bearer {reg['token']}"}
        r = api.c.post("/api/v1/auth/change-password", headers=h,
                       json={"current_password": "password123", "new_password": "password456"})
        ok(r.status_code == 200, "change password")
        me = api.get("/me", "alex.commuter")
        return f"login, wrong password rejected, register, change password; logged in as {me['name']}"

    @check("FR-2", "Class schedule access")
    def _():
        ics = api.get("/schedule/sample-ics", "riley.resident")["ics"]
        added = api.send("POST", "/schedule/import-ics", "riley.resident", {"ics": ics})
        classes = api.get("/schedule", "riley.resident")
        ok(len(classes) >= len(added) > 0, "imported classes listed")
        api.send("POST", "/schedule", "riley.resident", {"course": "BAD 1", "building_id": "gab", "days": "M",
                                                         "start": "25:00", "end": "26:00"}, 400)
        api.get("/schedule/next", "riley.resident")
        return (f"imported {len(added)} classes from a calendar file; {len(classes)} on the schedule; "
                f"a class at 25:00 is refused")

    @check("FR-3", "Select destination")
    def _():
        b = api.get("/buildings")
        ok(len(b) >= 10, "buildings")
        rec = api.send("POST", "/recommendations", "alex.commuter",
                       {"building_id": "gab", "origin": {"lat": ALEX_HOME[0], "lng": ALEX_HOME[1]}})
        return f"{len(b)} buildings to choose from; destination '{rec['building']['name']}' accepted"

    @check("FR-4", "Display parking lots")
    def _():
        lots = api.get("/lots")
        ok(len(lots) == 12 and all(len(x["polygon"]) >= 4 for x in lots), "12 lots with outlines")
        return f"{len(lots)} lots with map outlines"

    @check("FR-5", "Parking availability")
    def _():
        lots = api.get("/lots")
        a = lots[0]["availability"]
        ok({"free", "capacity", "status", "trend"} <= set(a), "availability fields")
        return f"e.g. {lots[0]['name']}: {a['free']} of {a['capacity']} free ({a['status']}, {a['trend']})"

    @check("FR-6", "Recommend best parking lot")
    def _():
        rec = api.send("POST", "/recommendations", "alex.commuter",
                       {"building_id": "gab", "origin": {"lat": ALEX_HOME[0], "lng": ALEX_HOME[1]}})
        r = rec["recommendations"]
        ok(r and r[0]["rank"] == 1 and all(x["permit"]["valid"] for x in r), "ranked valid lots")
        return f"best: {r[0]['name']} ({r[0]['explanation']})"

    @check("FR-7", "Parking prediction")
    def _():
        p = api.get("/lots/welch_lot/prediction")
        fc = api.get("/lots/welch_lot/forecast", hours=4)
        o = api.get("/lots/welch_lot/outlook")
        m = api.get("/model")
        ok(0 <= p["fill_probability"] <= 1 and len(fc) == 9, "prediction + forecast")
        acc = ""
        if m.get("metrics") and m["metrics"].get("headline"):
            h = m["metrics"]["headline"]
            acc = f"; held-out error {h['mae_spaces_30_min']} spaces at 30 min vs {h['baseline_historical_average_30_min']} for the historical average"
        return f"{m['label']} ({m['status']}). Welch: {o['summary']}{acc}"

    @check("FR-8", "Navigation (driving)")
    def _():
        r = api.send("POST", "/directions", "alex.commuter", {
            "mode": "drive", "origin": {"lat": ALEX_HOME[0], "lng": ALEX_HOME[1]}, "dest_type": "lot",
            "dest_id": "welch_lot"})
        ok(len(r["polyline"]) >= 2 and r["maneuvers"][-1]["type"] == "arrive", "route with maneuvers")
        return (f"{r['distance_m'] / 1609.344:.1f} mi, {r['duration_min']:.0f} min, {len(r['maneuvers'])} instructions "
                f"via {r['provider_label']}; first: \"{r['maneuvers'][0]['text']}\"")

    @check("FR-9", "Walking directions")
    def _():
        r = api.send("POST", "/directions", "alex.commuter", {
            "mode": "walk", "origin": {"lat": 33.2142, "lng": -97.1524}, "dest_type": "building", "dest_id": "gab"})
        ok(r["entrance"] and r["maneuvers"][-1]["type"] == "arrive", "walk to an entrance")
        return f"Welch Lot to GAB: {r['duration_min']:.0f} min to the {r['entrance']['name']} via {r['provider_label']}"

    @check("FR-10", "Parking alerts")
    def _():
        api.send("POST", "/favorites", "alex.commuter", {"kind": "lot", "item_id": "welch_lot", "on": True})
        filled = api.send("POST", "/demo/lot", "pat.admin", {"lot_id": "welch_lot", "mode": "full", "minutes": 60})
        ok(filled["status"] == "full", f"Fill lot should show Full, got {filled['status']}")
        api.send("POST", "/demo/check-alerts", "pat.admin")
        notes = api.get("/notifications", "alex.commuter")
        ok(any("welch" in (n.get("data") or {}).get("lot_id", "") or "Welch" in n["title"] for n in notes),
           "a Welch alert")
        n = next(n for n in notes if "Welch" in n["title"] or "Welch" in n["body"])
        return f"\"{n['title']}\" - {n['body'][:80]}"

    @check("FR-11", "Alternative parking")
    def _():
        alt = api.get("/lots/welch_lot/alternatives", "alex.commuter", building_id="gab")
        ok(alt["recommendations"] and all(r["lot_id"] != "welch_lot" for r in alt["recommendations"]), "others")
        return f"instead of Welch: {', '.join(r['name'] for r in alt['recommendations'])}"

    @check("FR-12", "Real-time parking updates")
    def _():
        before = next(x for x in api.get("/lots") if x["id"] == "stadium_lot")["availability"]["free"]
        api.send("POST", "/admin/ingest/events", "pat.admin", {"lot_id": "stadium_lot", "kind": "enter", "count": 25})
        after = next(x for x in api.get("/lots") if x["id"] == "stadium_lot")["availability"]["free"]
        ok(after == max(0, before - 25), f"{before} -> {after}")
        return f"25 cars entered Stadium Lot: {before} -> {after} free"

    @check("FR-13", "Student parking feedback")
    def _():
        r = api.send("POST", "/reports", "morgan.faculty",
                     {"lot_id": "chestnut_lot", "kind": "full", "demo_skip_location": True})
        far = api.send("POST", "/reports", "sam.garage",
                       {"lot_id": "chestnut_lot", "kind": "full", "lat": 33.10, "lng": -97.0})
        ok(r["accepted"] and not far["accepted"], "accept near / reject far")
        return f"report accepted ({r.get('effect')}); report from 10 km away rejected ({far.get('reason')})"

    @check("FR-14", "Parking administration")
    def _():
        ok(api.c.get("/api/v1/admin/reports", headers=api.login("alex.commuter")).status_code == 403, "students blocked")
        api.send("PATCH", "/admin/lots/maple_lot", "pat.admin", {"note": "Checked by script"})
        log = api.get("/admin/audit-log", "pat.admin")
        reps = api.get("/admin/reports", "pat.admin")
        return f"admin-only; lot note saved; {len(log)} audit entries; {len(reps)} reports to review"

    @check("FR-15", "Permit profile")
    def _():
        me = api.send("PATCH", "/me", "casey.visitor", {"permit": "commuter"})
        api.send("PATCH", "/me", "casey.visitor", {"permit": "none"})
        return f"pass changed to {me['permit_label']} and back"

    @check("FR-16", "Permit-based lot filtering")
    def _():
        lots = api.get("/lots", permit="commuter")
        bad = [x["name"] for x in lots if not x["permit"]["valid"]]
        ok(bad, "some lots invalid for commuters")
        return f"{len(lots) - len(bad)} valid, {len(bad)} not valid for a commuter pass (e.g. {bad[0]})"

    @check("FR-17", "Time-based permit rules")
    def _():
        lot = next(x for x in api.get("/lots", permit="commuter") if x["id"] == "chestnut_lot")
        ok(lot["rules_summary"], "plain-English rules")
        return f"Chestnut: {'; '.join(lot['rules_summary'][:2])}"

    @check("FR-18", "No-pass options")
    def _():
        opts = api.get("/lots/no-pass-options")
        ok(opts, "visitor lots")
        return f"{len(opts)} lots usable without a pass (e.g. {opts[0]['name']})"

    @check("FR-19", "Event and game-day restrictions")
    def _():
        g = api.send("POST", "/demo/game-day", "pat.admin")
        ev = api.get("/events", upcoming=True)
        ok(ev, "upcoming events")
        return f"game day started ({g.get('title', 'event')}); {len(ev)} upcoming restriction(s)"

    @check("FR-20", "Building search")
    def _():
        r1 = api.get("/search", q="BLB 055")
        r2 = api.get("/search", q="libary")
        ok(r1 and r1[0]["room"] == "055" and r2 and r2[0]["id"] == "willis", "room + typo")
        return f"'BLB 055' -> {r1[0]['name']} room {r1[0]['room']}; 'libary' -> {r2[0]['name']}"

    @check("FR-21", "Building entrances")
    def _():
        b = next(x for x in api.get("/buildings") if x["id"] == "gab")
        ok(b["entrances"], "entrances")
        return f"GAB has {len(b['entrances'])} entrances ({', '.join(e['name'] for e in b['entrances'])})"

    @check("FR-22", "Campus points of interest")
    def _():
        pois = api.get("/pois", category="dining")
        ok(pois, "dining")
        return f"{len(pois)} dining places (e.g. {pois[0]['name']})"

    @check("FR-23", "Accessible routing")
    def _():
        r = api.send("POST", "/directions", "alex.commuter", {
            "mode": "walk", "origin": {"lat": 33.2142, "lng": -97.1524}, "dest_type": "building", "dest_id": "gab",
            "accessible": True})
        ok(r["entrance"]["accessible"], "accessible entrance")
        return f"routed to the accessible {r['entrance']['name']} ({r['duration_min']:.0f} min at wheelchair pace)"

    @check("FR-24", "Leave-by alerts")
    def _():
        lb = api.get("/schedule/leave-by", "alex.commuter", lat=ALEX_HOME[0], lng=ALEX_HOME[1])
        ok(lb and lb.get("leave_by"), "leave-by time")
        return f"{lb['class']['course']}: leave by {lb['leave_by'][11:16]} for {lb['lot']['name']}"

    @check("FR-25", "Multi-class day planning")
    def _():
        plan = api.get("/schedule/day-plan", "alex.commuter")
        return f"{len(plan['classes'])} classes, {len(plan['transitions'])} walks checked" + (
            f" (first: {plan['transitions'][0]['message']})" if plan["transitions"] else "")

    @check("FR-26", "Park-and-walk comparison")
    def _():
        rec = api.send("POST", "/recommendations", "alex.commuter",
                       {"building_id": "willis", "origin": {"lat": ALEX_HOME[0], "lng": ALEX_HOME[1]}})
        r = rec["recommendations"][0]
        ok({"drive_minutes", "walk_minutes", "total_minutes", "chance_of_space"} <= set(r), "comparison fields")
        return f"{len(rec['recommendations'])} options with drive/walk/total/chance (best total {r['total_minutes']:.0f} min)"

    @check("FR-27", "Save parked location")
    def _():
        api.send("POST", "/saved-parking", "alex.commuter",
                 {"lat": 33.2142, "lng": -97.1524, "level": "1", "note": "near the stairs"})
        saved = api.get("/saved-parking", "alex.commuter")
        back = api.send("POST", "/directions", "alex.commuter", {
            "mode": "walk", "origin": {"lat": GAB_ENTRANCE_AREA[0], "lng": GAB_ENTRANCE_AREA[1]},
            "dest_type": "saved_parking"})
        ok(saved["lot_id"] == "welch_lot", "lot detected from position")
        return f"saved in {saved['lot_name']}; walk back {back['duration_min']:.0f} min"

    @check("FR-28", "Favorite lots and buildings")
    def _():
        api.send("POST", "/favorites", "riley.resident", {"kind": "building", "item_id": "lsc", "on": True})
        fav = api.get("/favorites", "riley.resident")
        ok("lsc" in fav["buildings"], "building favorite")
        return f"{len(fav['lots'])} favorite lots, {len(fav['buildings'])} favorite buildings"

    @check("FR-29", "Offline campus map")
    def _():
        b = api.get("/bundle", permit="commuter")
        ok(b["lots"] and b["buildings"] and b["pois"], "bundle")
        return f"offline bundle: {len(b['lots'])} lots, {len(b['buildings'])} buildings, {len(b['pois'])} places"


if __name__ == "__main__":
    raise SystemExit(main())
