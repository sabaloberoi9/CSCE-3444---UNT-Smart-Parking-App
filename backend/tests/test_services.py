"""Service-level tests using simulated data. Run from backend/:  python -m pytest  (or python -m unittest)"""

from __future__ import annotations

import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path

from app.config import Settings
from app.services.clock import SimClock
from app.services.core import ParkingService, ServiceError
from app.services.permits import check_permit, describe_rules

ALEX_HOME = (33.1850, -97.1150)
WED_0940 = datetime(2026, 9, 16, 9, 40)  # simulated semester week 5, Wednesday


def make_service(when: datetime = WED_0940) -> ParkingService:
    tmp = tempfile.mkdtemp()
    s = Settings()
    s.db_path = Path(tmp) / "test.db"
    return ParkingService(s, SimClock(when, speed=0), reset=True)


class PermitRulesTest(unittest.TestCase):
    def test_commuter_valid_in_commuter_lot_during_enforcement(self):
        self.assertTrue(check_permit("welch_lot", "commuter", WED_0940, []).valid)

    def test_commuter_invalid_in_faculty_lot_during_enforcement(self):
        self.assertFalse(check_permit("chestnut_lot", "commuter", WED_0940, []).valid)

    def test_time_based_rule_opens_lot_after_hours(self):  # FR-17
        evening = WED_0940.replace(hour=20)
        self.assertTrue(check_permit("chestnut_lot", "commuter", evening, []).valid)
        self.assertTrue(check_permit("chestnut_lot", "none", evening, []).valid)

    def test_resident_lot_always_restricted(self):
        night = WED_0940.replace(hour=23, minute=30)
        self.assertFalse(check_permit("mgv_resident_lot", "commuter", night, []).valid)

    def test_no_pass_gets_pay_by_hour(self):  # FR-18
        c = check_permit("highland_garage", "none", WED_0940, [])
        self.assertTrue(c.valid)
        self.assertTrue(c.requires_payment)

    def test_closure_blocks_everyone(self):  # FR-19
        ev = [{"lot_ids": ["welch_lot"], "start": "2026-09-16T08:00", "end": "2026-09-16T12:00",
               "effect": "closed", "title": "Repaving"}]
        c = check_permit("welch_lot", "commuter", WED_0940, ev)
        self.assertFalse(c.valid)
        self.assertIn("Repaving", c.reason)


class RulesSummaryTest(unittest.TestCase):  # FR-17
    def test_rules_described_in_plain_english(self):
        lines = describe_rules("welch_lot")
        self.assertIn("Commuter Student: Mon–Fri, 7:00 AM–7:00 PM", lines)
        self.assertTrue(any("7:00 PM–7:00 AM" in x for x in lines))

    def test_pay_by_hour_mentioned(self):
        self.assertIn("Everyone: pay by hour ($3.00/hr)", describe_rules("union_visitor_lot"))
        self.assertTrue(describe_rules("highland_garage")[-1].startswith("Anyone else: pay by hour"))

    def test_lots_view_includes_rules(self):
        lots = make_service().lots_view("commuter")
        self.assertTrue(all(lot["rules_summary"] for lot in lots))


class AuthTest(unittest.TestCase):  # FR-1
    def setUp(self):
        self.svc = make_service()

    def test_register_then_login(self):
        s = self.svc.register("Jamie Lee", "Jamie.Lee@my.unt.edu", "password123", "resident")
        self.assertEqual(s["user"]["email"], "jamie.lee@my.unt.edu")
        self.assertEqual(s["user"]["permit"], "resident")
        self.assertEqual(s["user"]["role"], "student")
        self.assertIn("token", self.svc.login("jamie.lee@my.unt.edu", "password123"))

    def test_register_validation(self):
        with self.assertRaises(ServiceError):
            self.svc.register("A", "not-an-email", "password123")
        with self.assertRaises(ServiceError):
            self.svc.register("A", "a@b.edu", "short")
        with self.assertRaises(ServiceError):
            self.svc.register("A", "a@b.edu", "password123", "platinum")
        with self.assertRaises(ServiceError) as dup:
            self.svc.register("Alex", "alex.commuter@demo.local", "password123")
        self.assertEqual(dup.exception.status, 409)

    def test_no_pass_account_is_visitor(self):
        self.assertEqual(self.svc.register("V", "v@demo.local", "password123")["user"]["role"], "visitor")

    def test_change_password(self):
        with self.assertRaises(ServiceError):
            self.svc.change_password("u_alex", "wrong-one", "newpassword1")
        with self.assertRaises(ServiceError):
            self.svc.change_password("u_alex", "demo1234", "demo1234")
        self.svc.change_password("u_alex", "demo1234", "newpassword1")
        self.assertIn("token", self.svc.login("alex.commuter@demo.local", "newpassword1"))
        with self.assertRaises(ServiceError):
            self.svc.login("alex.commuter@demo.local", "demo1234")


class ProfileTest(unittest.TestCase):  # FR-15, FR-23, FR-10 preferences
    def setUp(self):
        self.svc = make_service()

    def test_update_name_permit_home_and_prefs(self):
        u = self.svc.update_profile("u_alex", {
            "name": "  Alex R. ", "permit": "garage", "home": {"lat": 33.2, "lng": -97.1, "label": "Dorm"},
            "accessible_routing": True, "notifications": {"near_full": False, "quiet_start": "22:00",
                                                          "quiet_end": "07:00"}})
        self.assertEqual(u["name"], "Alex R.")
        self.assertEqual(u["permit"], "garage")
        self.assertEqual(u["home"]["label"], "Dorm")
        self.assertTrue(u["accessible_routing"])
        self.assertFalse(u["notifications"]["near_full"])
        self.assertEqual(u["notifications"]["quiet_start"], "22:00")

    def test_role_follows_pass(self):
        uid = self.svc.register("V", "v2@demo.local", "password123")["user"]["id"]
        self.assertEqual(self.svc.update_profile(uid, {"permit": "commuter"})["role"], "student")
        self.assertEqual(self.svc.update_profile(uid, {"permit": "none"})["role"], "visitor")
        self.assertEqual(self.svc.update_profile("u_pat", {"permit": "none"})["role"], "admin")

    def test_bad_values_rejected(self):
        for bad in ({"permit": "platinum"}, {"name": "   "}, {"notifications": {"quiet_start": "25:00"}}):
            with self.assertRaises(ServiceError):
                self.svc.update_profile("u_alex", bad)


class RecommendationTest(unittest.TestCase):
    def setUp(self):
        self.svc = make_service()

    def test_only_valid_lots_recommended(self):  # FR-6, FR-16
        rec = self.svc.recommend("commuter", ALEX_HOME, "gab")
        self.assertTrue(rec["recommendations"])
        for r in rec["recommendations"]:
            self.assertTrue(r["permit"]["valid"], r)
        excluded = {e["lot_id"] for e in rec["excluded"]}
        self.assertIn("chestnut_lot", excluded)
        self.assertIn("mgv_resident_lot", excluded)

    def test_ranked_by_score(self):
        recs = self.svc.recommend("commuter", ALEX_HOME, "gab")["recommendations"]
        scores = [r["score"] for r in recs]
        self.assertEqual(scores, sorted(scores))

    def test_full_lot_drops_in_ranking(self):  # FR-7, FR-11
        first = self.svc.recommend("commuter", ALEX_HOME, "gab")["recommendations"][0]["lot_id"]
        self.svc.demo_lot(first, "full", 120)
        self.svc.demo_simulated_reports(first, "full", 3, include_spam=False)
        recs = self.svc.recommend("commuter", ALEX_HOME, "gab")["recommendations"]
        self.assertNotEqual(recs[0]["lot_id"], first)
        alt = self.svc.alternatives(first, "commuter", "gab")
        self.assertNotIn(first, [r["lot_id"] for r in alt["recommendations"]])

    def test_accessible_uses_accessible_entrance(self):  # FR-23
        recs = self.svc.recommend("commuter", ALEX_HOME, "gab", accessible=True)["recommendations"]
        self.assertTrue(all(r["entrance"]["accessible"] for r in recs))

    def test_game_day_reserves_event_lots(self):  # FR-19
        self.svc.demo_game_day("u_pat")
        rec = self.svc.recommend("commuter", ALEX_HOME, "coliseum")
        ids = [r["lot_id"] for r in rec["recommendations"]]
        self.assertNotIn("coliseum_lot", ids)

    def test_unknown_building(self):
        with self.assertRaises(ServiceError):
            self.svc.recommend("commuter", ALEX_HOME, "nope")


class PredictionTest(unittest.TestCase):
    def test_prediction_fields_and_bounds(self):
        svc = make_service()
        p = svc.predict_lot("welch_lot", WED_0940 + timedelta(minutes=30))
        self.assertGreaterEqual(p["fill_probability"], 0)
        self.assertLessEqual(p["fill_probability"], 1)
        self.assertGreaterEqual(p["predicted_free"], 0)

    def test_night_less_busy_than_midday(self):
        svc = make_service()
        midday = svc.predict_lot("welch_lot", WED_0940.replace(hour=11, minute=30))
        night = svc.predict_lot("welch_lot", WED_0940.replace(hour=23, minute=0))
        self.assertGreater(night["predicted_free"], midday["predicted_free"])


class TwoStagePredictionTest(unittest.TestCase):  # FR-7
    def setUp(self):
        self.svc = make_service()
        if self.svc.predictor.method != "two_stage_model":
            self.skipTest("trained model not found - run python -m simulation.train_model")

    def test_live_correction_reacts_to_a_lot_that_fills_unexpectedly(self):
        lot, now = "stadium_lot", WED_0940
        calm = self.svc.predict_lot(lot, now + timedelta(minutes=30))
        self.svc.demo_lot(lot, "full", 120)
        soon = self.svc.predict_lot(lot, now + timedelta(minutes=30))
        later = self.svc.predict_lot(lot, now + timedelta(hours=4))
        self.assertGreater(soon["predicted_fraction"], calm["predicted_fraction"] + 0.3)
        self.assertGreater(soon["fill_probability"], calm["fill_probability"])
        # the effect fades: 4 hours out the forecast is back near normal
        self.assertLess(later["predicted_fraction"], soon["predicted_fraction"])

    def test_full_lot_at_a_busy_time_is_predicted_full_on_arrival(self):
        st = self.svc.live.lots["welch_lot"]
        self.svc.live.ingest_event("welch_lot", "enter", st.capacity, WED_0940)  # completely full right now
        p = self.svc.predict_lot("welch_lot", WED_0940 + timedelta(minutes=10))
        self.assertGreater(p["fill_probability"], 0.5)
        self.assertLessEqual(p["predicted_free"], 10)

    def test_correction_table_is_sensible(self):
        p = self.svc.predictor
        a0, b0, s0 = p.correction(0)
        self.assertAlmostEqual(a0, 1.0)
        a = [p.correction(m)[0] for m in (15, 30, 60, 120, 240, 480)]
        self.assertEqual(a, sorted(a, reverse=True))           # today's difference fades with time
        s = [p.correction(m)[2] for m in (5, 15, 60, 240)]
        self.assertEqual(s, sorted(s))                          # uncertainty grows with time ahead

    def test_outlook_says_when_a_full_lot_frees_up(self):
        self.svc.demo_lot("maple_lot", "full", 60)
        o = self.svc.lot_outlook("maple_lot")
        self.assertTrue(o["full_now"])
        self.assertIn("Full now", o["summary"])
        quiet = self.svc.lot_outlook("stadium_lot")
        self.assertFalse(quiet["full_now"])
        self.assertTrue(quiet["summary"])

    def test_model_info_reports_accuracy(self):
        info = self.svc.model_info()
        self.assertEqual(info["status"], "ready")
        self.assertLess(info["metrics"]["headline"]["mae_spaces_30_min"],
                        info["metrics"]["headline"]["baseline_historical_average_30_min"])


class FallbackPredictionTest(unittest.TestCase):  # TR-32
    def test_missing_model_falls_back_to_history_or_pattern(self):
        from app.services.prediction import Predictor

        p = Predictor(Path(tempfile.mkdtemp()) / "none.joblib", Path(tempfile.mkdtemp()) / "none.csv")
        self.assertEqual(p.method, "pattern")
        out = p.predict_many([("welch_lot", WED_0940 + timedelta(minutes=30))], WED_0940, {"welch_lot": 0.5},
                             {"welch_lot": 300})
        self.assertTrue(0 <= out[0].fill_probability <= 1)


class ScheduleTest(unittest.TestCase):
    def setUp(self):
        self.svc = make_service()

    def test_next_class_and_leave_by(self):  # FR-2, FR-24
        nxt = self.svc.next_class("u_alex")
        self.assertEqual(nxt["course"], "PSCI 1040")
        plan = self.svc.leave_by("u_alex")
        self.assertIsNotNone(plan["lot"])
        self.assertLess(datetime.fromisoformat(plan["leave_by"]), nxt["start_dt"])

    def test_day_plan_flags_far_back_to_back(self):  # FR-25
        plan = self.svc.day_plan("u_alex")
        statuses = {(t["from"], t["to"]): t["status"] for t in plan["transitions"]}
        self.assertEqual(statuses[("PSCI 1040", "CSCE 3444")], "too_short")

    def test_import_sample_calendar_once(self):  # FR-2
        added = self.svc.import_ics("u_riley", self.svc.sample_ics())
        self.assertEqual({c["course"] for c in added}, {"CSCE 3444", "EENG 2710", "CSCE 2100"})
        self.assertEqual(next(c for c in added if c["course"] == "EENG 2710")["building_id"], "env")
        self.assertEqual(self.svc.import_ics("u_riley", self.svc.sample_ics()), [])  # no duplicates

    def test_import_skips_bad_events_and_converts_utc(self):
        ics = ("BEGIN:VCALENDAR\r\n"
               "BEGIN:VEVENT\r\nSUMMARY:Orientation\r\nDTSTART;VALUE=DATE:20260824\r\nDTEND;VALUE=DATE:20260825\r\n"
               "LOCATION:UNION Ballroom\r\nEND:VEVENT\r\n"
               "BEGIN:VEVENT\r\nSUMMARY:MATH 1710 Calculus\r\nDTSTART:20260824T233000Z\r\nDTEND:20260825T011000Z\r\n"
               "RRULE:FREQ=WEEKLY;BYDAY=MO\r\nLOCATION:GAB 201\r\nEND:VEVENT\r\n"
               "BEGIN:VEVENT\r\nSUMMARY:BIOL 1710 Biology\r\nDTSTART:20260824T180000Z\r\nDTEND:20260824T192000Z\r\n"
               "RRULE:FREQ=WEEKLY;BYDAY=MO,WE\r\nLOCATION:LSC 105\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
        added = self.svc.import_ics("u_riley", ics)
        bio = next(c for c in added if c["course"] == "BIOL 1710")
        self.assertEqual((bio["start"], bio["end"]), ("13:00", "14:20"))  # 18:00Z = 1:00 PM Central (CDT)
        self.assertEqual(bio["days"], "MW")
        calc = next(c for c in added if c["course"] == "MATH 1710")
        self.assertEqual((calc["start"], calc["end"]), ("18:30", "20:10"))
        self.assertNotIn("Orientation", [c["course"] for c in added])

    def test_import_rejects_non_calendar(self):
        with self.assertRaises(ServiceError):
            self.svc.import_ics("u_alex", "hello")

    def test_add_class_validation(self):
        with self.assertRaises(ServiceError):
            self.svc.add_class("u_alex", {"course": "X", "building_id": "gab", "days": "MZ", "start": "10:00",
                                          "end": "11:00"})

    def test_import_ics(self):  # TR-6
        ics = ("BEGIN:VCALENDAR\nBEGIN:VEVENT\nSUMMARY:HIST 2610\nDTSTART:20260915T140000\n"
               "DTEND:20260915T152000\nRRULE:FREQ=WEEKLY;BYDAY=TU,TH\nLOCATION:WH 116\nEND:VEVENT\nEND:VCALENDAR")
        added = self.svc.import_ics("u_alex", ics)
        self.assertEqual(len(added), 1)
        self.assertEqual(added[0]["days"], "TR")
        self.assertEqual(added[0]["building_id"], "wooten")


class ReportsTest(unittest.TestCase):
    def setUp(self):
        self.svc = make_service()

    def test_three_reports_mark_full_and_spam_rejected(self):  # FR-13, TR-26
        results = self.svc.demo_simulated_reports("maple_lot", "full", 3, include_spam=True)
        self.assertTrue(all(r["accepted"] for r in results[:3]))
        self.assertFalse(results[3]["accepted"])  # duplicate
        self.assertFalse(results[4]["accepted"])  # too far away
        self.assertTrue(self.svc.availability("maple_lot")["reported_full"])

    def test_report_requires_location(self):
        r = self.svc.submit_report("u_alex", "maple_lot", "full", None, None)
        self.assertFalse(r["accepted"])


class AlertsTest(unittest.TestCase):
    def test_full_favorite_triggers_alert_with_alternative(self):  # FR-10, FR-11
        svc = make_service()
        svc.demo_lot("welch_lot", "full", 60)
        svc.demo_simulated_reports("welch_lot", "full", 3, include_spam=False)
        svc.check_alerts()
        notes = svc.notifications("u_alex")
        full = [n for n in notes if n["kind"] == "lot_full"]
        self.assertTrue(full)
        self.assertIn("Try", full[0]["body"])
        # de-duplicated on the next check
        svc.check_alerts()
        self.assertEqual(len([n for n in svc.notifications("u_alex") if n["kind"] == "lot_full"]), len(full))

    def test_quiet_hours_suppress(self):
        svc = make_service()
        svc.update_profile("u_alex", {"notifications": {"quiet_start": "09:00", "quiet_end": "10:00"}})
        svc.demo_lot("welch_lot", "full", 60)
        svc.check_alerts()
        self.assertFalse(svc.notifications("u_alex"))


class AdminAndMiscTest(unittest.TestCase):
    def setUp(self):
        self.svc = make_service()

    def test_admin_capacity_change_audited(self):  # FR-14
        self.svc.admin_update_lot("u_pat", "welch_lot", 300, "Section B closed")
        lot = next(x for x in self.svc.lots_view() if x["id"] == "welch_lot")
        self.assertEqual(lot["capacity"], 300)
        self.assertEqual(self.svc.audit_log()[0]["action"], "update_lot")

    def test_admin_closure_marks_lot_closed(self):
        now = self.svc.clock.now()
        self.svc.admin_create_event("u_pat", {"title": "Sealcoat", "effect": "closed", "lot_ids": ["maple_lot"],
                                              "start": now.isoformat(), "end": (now + timedelta(hours=2)).isoformat()})
        self.assertEqual(self.svc.availability("maple_lot")["status"], "closed")

    def test_search_code_room_alias_and_typo(self):  # FR-20
        self.assertEqual(self.svc.search("BLB 055")[0]["room"], "055")
        self.assertEqual(self.svc.search("super pit")[0]["id"], "coliseum")
        self.assertEqual(self.svc.search("libary")[0]["id"], "willis")

    def test_saved_parking_detects_lot(self):  # FR-27
        saved = self.svc.save_parking("u_alex", 33.2138, -97.1520, level=None, row="C")
        self.assertEqual(saved["lot_id"], "welch_lot")
        route = self.svc.directions("walk", (33.2127, -97.1500), "saved_parking", None, user_id="u_alex")
        self.assertGreater(route["duration_min"], 0)

    def test_login(self):  # FR-1
        self.assertIn("token", self.svc.login("alex.commuter@demo.local", "demo1234"))
        with self.assertRaises(ServiceError):
            self.svc.login("alex.commuter@demo.local", "wrong")

    def test_live_feed_moves_counts(self):  # FR-12, TR-60
        clock = self.svc.clock
        before = self.svc.availability("welch_lot")["occupied"]
        clock.set(clock.now() + timedelta(hours=6))
        self.svc.tick()  # >24h jumps snap; 6h follows the feed
        after = self.svc.availability("welch_lot")["occupied"]
        self.assertNotEqual(before, after)

    def test_bundle_for_offline(self):  # FR-29
        b = self.svc.bundle("commuter")
        self.assertTrue(b["demo_mode"])
        self.assertEqual(len(b["lots"]), 12)
        self.assertEqual(len(b["buildings"]), 16)
        self.assertTrue(b["pois"])
        self.assertIn("events", b)

    def test_poi_filter(self):  # FR-22
        dining = self.svc.pois("dining")
        self.assertTrue(dining)
        self.assertTrue(all(p["category"] == "dining" for p in dining))
        self.assertEqual(len(self.svc.pois()), 13)
        with self.assertRaises(ServiceError):
            self.svc.pois("casino")

    def test_favorites_lots_and_buildings(self):  # FR-28
        favs = self.svc.set_favorite("u_riley", "building", "lsc", True)
        self.assertIn("lsc", favs["buildings"])
        favs = self.svc.set_favorite("u_riley", "lot", "mgv_resident_lot", True)
        self.assertIn("mgv_resident_lot", favs["lots"])
        favs = self.svc.set_favorite("u_riley", "building", "lsc", False)
        self.assertNotIn("lsc", favs["buildings"])
        with self.assertRaises(ServiceError):
            self.svc.set_favorite("u_riley", "building", "nope", True)

    def test_building_entrances_and_walk_directions(self):  # FR-9, FR-21
        route = self.svc.directions("walk", (33.2138, -97.1520), "building", "gab")
        self.assertIn("Entrance", route["entrance"]["name"])
        self.assertGreater(route["duration_min"], 0)
        self.assertTrue(route["steps"][-1].startswith("Arrive at General Academic Building"))
        acc = self.svc.directions("walk", (33.2138, -97.1520), "building", "gab", accessible=True)
        self.assertTrue(acc["entrance"]["accessible"])
        self.assertGreater(acc["duration_min"], route["duration_min"] * 0.9)

    def test_drive_directions_to_lot(self):  # FR-8
        route = self.svc.directions("drive", ALEX_HOME, "lot", "welch_lot")
        self.assertEqual(route["mode"], "drive")
        self.assertGreaterEqual(len(route["polyline"]), 2)
        self.assertIn("eta", route)

    def test_upcoming_events_and_game_day(self):  # FR-19
        self.svc.demo_game_day("u_pat")
        events = self.svc.upcoming_events()
        game = next(e for e in events if e["type"] == "game_day")
        self.assertTrue(game["active"])
        self.assertIn("Coliseum Lot", game["lot_names"])

    def test_admin_sees_reports_including_rejected(self):  # FR-14, FR-13
        self.svc.demo_simulated_reports("maple_lot", "full", 2, include_spam=True)
        rows = self.svc.recent_reports()
        self.assertTrue(any(r["accepted"] for r in rows))
        self.assertTrue(any(not r["accepted"] for r in rows))
        self.assertEqual(rows[0]["lot_name"], "Maple Street Lot")

    def test_no_pass_options_all_valid(self):  # FR-18
        opts = self.svc.no_pass_options()
        self.assertTrue(opts)
        self.assertTrue(all(o["permit"]["valid"] for o in opts))
        self.assertIn("union_visitor_lot", [o["id"] for o in opts])

    def test_seed_counts(self):
        counts = self.svc.db.counts()
        self.assertEqual(counts["users"], 26)
        self.assertGreater(counts["classes"], 0)
        self.assertEqual(counts["favorites"], 4)


if __name__ == "__main__":
    unittest.main()


class VerificationFixesTest(unittest.TestCase):
    """Regression tests for the problems found in the v2.0 verification (2026-11-30)."""

    def setUp(self):
        self.svc = make_service()

    def test_class_with_impossible_time_is_rejected(self):  # FR-2
        for start, end in (("25:00", "26:00"), ("09:75", "10:00"), ("9:00", "10:00"), ("24:00", "24:30")):
            with self.assertRaises(ServiceError):
                self.svc.add_class("u_alex", {"course": "BAD 1", "building_id": "gab", "days": "M",
                                              "start": start, "end": end})
        ok = self.svc.add_class("u_alex", {"course": "OK 1", "building_id": "gab", "days": "M",
                                           "start": "00:00", "end": "23:59"})
        self.assertEqual(ok["start"], "00:00")

    def test_stored_bad_class_does_not_break_schedule_or_alerts(self):  # FR-2, FR-24, FR-25
        # a row saved by a build that accepted "25:00"
        self.svc.db.execute(
            'INSERT INTO classes (user_id, course, title, building_id, room, days, start, "end") VALUES (?,?,?,?,?,?,?,?)',
            ("u_alex", "BAD 1", None, "gab", None, "MW", "25:00", "26:00"))
        self.assertIsNotNone(self.svc.next_class("u_alex"))
        self.assertIn("leave_by", self.svc.leave_by("u_alex"))
        self.assertNotIn("BAD 1", [c["course"] for c in self.svc.day_plan("u_alex")["classes"]])
        self.svc.check_alerts()  # must not raise
        self.assertIn("BAD 1", [c["course"] for c in self.svc.classes("u_alex")])  # still listed, so it can be removed

    def test_demo_fill_marks_every_lot_full_at_once(self):  # FR-10, FR-11, TR-67
        for lot in self.svc.lots_view():
            snap = self.svc.demo_lot(lot["id"], "full", 60)
            self.assertEqual(snap["status"], "full", lot["id"])
            self.assertEqual(snap["free"], 0, lot["id"])

    def test_demo_filled_lot_stays_full_while_the_feed_runs(self):
        svc = make_service()
        svc.clock = SimClock(WED_0940, speed=0)
        svc.demo_lot("union_visitor_lot", "full", 120)
        for minute in range(1, 61):
            svc.live.simulate_tick(WED_0940 + timedelta(minutes=minute), set())
            self.assertEqual(svc.live.snapshot("union_visitor_lot", WED_0940 + timedelta(minutes=minute))["status"],
                             "full")

    def test_demo_controls_only_for_demo_accounts_and_admins(self):  # TR-67
        new = self.svc.register("Jamie Lee", "jamie.lee@my.unt.edu", "password123", "commuter")["user"]
        self.assertFalse(new["demo_controls"])
        self.assertTrue(self.svc.login("alex.commuter@demo.local", "demo1234")["user"]["demo_controls"])
        self.assertTrue(self.svc.login("pat.admin@demo.local", "demo1234")["user"]["demo_controls"])

    def test_auto_demo_start_leaves_time_before_the_next_class(self):  # FR-24
        from app.services.core import demo_start_time

        monday = datetime(2026, 11, 30, 12, 0)
        start = demo_start_time("auto", monday)
        self.assertEqual((start.hour, start.minute), (9, 15))
        self.assertEqual(demo_start_time("auto", datetime(2026, 12, 5, 12, 0)).weekday(), 0)  # Saturday -> Monday
        svc = make_service(start)
        plan = svc.leave_by("u_alex")
        self.assertEqual(plan["class"]["course"], "PSCI 1040")
        self.assertGreaterEqual(plan["minutes_until_leave"], 10)

    def test_forecast_is_one_batch_and_matches_single_predictions(self):  # FR-7
        calls = []
        real = self.svc.predictor.predict_many
        self.svc.predictor.predict_many = lambda *a, **k: calls.append(1) or real(*a, **k)
        points = self.svc.lot_forecast("welch_lot", 6, 15)
        self.assertEqual(len(points), 25)
        self.assertEqual(len(calls), 1)
        for p in points[::6]:
            single = self.svc.predict_lot("welch_lot", datetime.fromisoformat(p["at"]))
            self.assertEqual(single["predicted_free"], p["predicted_free"])
            self.assertEqual(single["fill_probability"], p["fill_probability"])

    def test_forecast_marks_only_the_closed_hours_unavailable(self):  # FR-7, FR-19
        self.svc.admin_create_event("u_pat", {
            "title": "Restriping", "effect": "closed", "lot_ids": ["welch_lot"],
            "start": (WED_0940 + timedelta(hours=1)).isoformat(), "end": (WED_0940 + timedelta(hours=2)).isoformat()})
        points = {p["minutes_ahead"]: p for p in self.svc.lot_forecast("welch_lot", 4, 30)}
        self.assertLess(points[30]["fill_probability"], 1.0)
        self.assertEqual(points[60]["fill_probability"], 1.0)
        self.assertEqual(points[90]["fill_probability"], 1.0)
        self.assertLess(points[150]["fill_probability"], 1.0)

    def test_upcoming_events_look_two_weeks_ahead(self):  # FR-19
        svc = make_service(datetime(2026, 11, 30, 9, 15))
        titles = [e["type"] for e in svc.upcoming_events()]
        self.assertIn("graduation", titles)  # 2026-12-11, eleven days ahead
        self.assertEqual(svc.upcoming_events(days=7), [])

    def test_env_file_is_read_and_real_environment_wins(self):  # TR-52
        import os

        from app.config import load_env_file

        path = Path(tempfile.mkdtemp()) / ".env"
        path.write_text("# comment\nUNT_TEST_A=from file\nUNT_TEST_B='quoted value'\nexport UNT_TEST_C=3\n\nnot a setting\n")
        os.environ["UNT_TEST_A"] = "from shell"
        try:
            self.assertEqual(sorted(load_env_file(path)), ["UNT_TEST_B", "UNT_TEST_C"])
            self.assertEqual(os.environ["UNT_TEST_A"], "from shell")
            self.assertEqual(os.environ["UNT_TEST_B"], "quoted value")
            self.assertEqual(os.environ["UNT_TEST_C"], "3")
            self.assertEqual(load_env_file(path.parent / "missing.env"), [])
        finally:
            for k in ("UNT_TEST_A", "UNT_TEST_B", "UNT_TEST_C"):
                os.environ.pop(k, None)
