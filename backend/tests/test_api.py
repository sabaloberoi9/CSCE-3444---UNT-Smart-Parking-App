"""API smoke tests. Skipped automatically if FastAPI isn't installed."""

from __future__ import annotations

import os
import tempfile
import unittest

try:
    from fastapi.testclient import TestClient
except ImportError:  # pragma: no cover
    TestClient = None


@unittest.skipIf(TestClient is None, "fastapi not installed")
class ApiTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        os.environ["DB_PATH"] = os.path.join(tempfile.mkdtemp(), "api.db")
        os.environ["TICK_SECONDS"] = "3600"
        os.environ["AUTO_PREPARE"] = "false"
        import importlib

        import app.config
        import app.main

        importlib.reload(app.config)
        importlib.reload(app.main)
        cls.client_cm = TestClient(app.main.app)
        cls.client = cls.client_cm.__enter__()
        r = cls.client.post("/api/v1/auth/login", json={"email": "alex.commuter@demo.local", "password": "demo1234"})
        cls.headers = {"Authorization": f"Bearer {r.json()['token']}"}
        r = cls.client.post("/api/v1/auth/login", json={"email": "pat.admin@demo.local", "password": "demo1234"})
        cls.admin = {"Authorization": f"Bearer {r.json()['token']}"}

    @classmethod
    def tearDownClass(cls):
        cls.client_cm.__exit__(None, None, None)

    def test_meta_and_lots(self):
        self.assertTrue(self.client.get("/api/v1/meta").json()["demo_mode"])
        lots = self.client.get("/api/v1/lots", params={"permit": "commuter"}).json()
        self.assertEqual(len(lots), 12)

    def test_requires_login(self):
        self.assertEqual(self.client.get("/api/v1/me").status_code, 401)

    def test_recommend(self):
        r = self.client.post("/api/v1/recommendations", headers=self.headers,
                             json={"building_id": "gab", "origin": {"lat": 33.185, "lng": -97.115}})
        self.assertEqual(r.status_code, 200)
        self.assertTrue(r.json()["recommendations"])

    def test_admin_forbidden_for_student(self):
        r = self.client.patch("/api/v1/admin/lots/welch_lot", headers=self.headers, json={"capacity": 10})
        self.assertEqual(r.status_code, 403)
        r = self.client.patch("/api/v1/admin/lots/welch_lot", headers=self.admin, json={"note": "ok"})
        self.assertEqual(r.status_code, 200)

    def test_register_and_change_password(self):  # FR-1
        body = {"name": "New Student", "email": "new.student@demo.local", "password": "password123",
                "permit": "resident"}
        r = self.client.post("/api/v1/auth/register", json=body)
        self.assertEqual(r.status_code, 201)
        h = {"Authorization": f"Bearer {r.json()['token']}"}
        self.assertEqual(self.client.get("/api/v1/me", headers=h).json()["permit"], "resident")
        self.assertEqual(self.client.post("/api/v1/auth/register", json=body).status_code, 409)
        short = {**body, "email": "other@demo.local", "password": "short"}
        self.assertEqual(self.client.post("/api/v1/auth/register", json=short).status_code, 422)
        r = self.client.post("/api/v1/auth/change-password", headers=h,
                             json={"current_password": "password123", "new_password": "password456"})
        self.assertEqual(r.status_code, 200)
        r = self.client.post("/api/v1/auth/login", json={"email": body["email"], "password": "password456"})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(self.client.post("/api/v1/auth/change-password",
                                          json={"current_password": "x", "new_password": "yyyyyyyy"}).status_code, 401)

    def test_profile_name_update(self):  # FR-15
        r = self.client.patch("/api/v1/me", headers=self.headers, json={"name": "Alex Rivera"})
        self.assertEqual(r.json()["name"], "Alex Rivera")

    def test_schedule_import_sample(self):  # FR-2
        ics = self.client.get("/api/v1/schedule/sample-ics", headers=self.headers).json()["ics"]
        r = self.client.post("/api/v1/schedule/import-ics", headers=self.headers, json={"ics": ics})
        self.assertEqual(r.status_code, 200)
        self.assertEqual(len(r.json()), 3)

    def test_admin_reports_and_audit(self):  # FR-14
        self.assertEqual(self.client.get("/api/v1/admin/reports", headers=self.headers).status_code, 403)
        self.assertEqual(self.client.get("/api/v1/admin/reports", headers=self.admin).status_code, 200)
        self.assertEqual(self.client.get("/api/v1/admin/audit-log", headers=self.admin).status_code, 200)

    def test_events_forecast_bundle(self):  # FR-19, FR-7, FR-29
        self.assertEqual(self.client.get("/api/v1/events", params={"upcoming": True}).status_code, 200)
        fc = self.client.get("/api/v1/lots/welch_lot/forecast", params={"hours": 4}).json()
        self.assertEqual(len(fc), 9)
        b = self.client.get("/api/v1/bundle", params={"permit": "commuter"}).json()
        self.assertTrue(b["lots"][0]["rules_summary"])

    def test_prediction_outlook_and_model_info(self):  # FR-7, TR-70
        o = self.client.get("/api/v1/lots/welch_lot/outlook").json()
        self.assertIn("summary", o)
        self.assertEqual(len(o["points"]), 25)  # every 15 min for 6 h
        m = self.client.get("/api/v1/model").json()
        self.assertIn(m["method"], ("two_stage_model", "model", "historical_average", "pattern"))
        self.assertTrue(m["how_it_works"])
        meta = self.client.get("/api/v1/meta").json()
        self.assertIn("prediction_label", meta)
        self.assertIn("routing", meta)

    def test_directions_return_turn_by_turn_and_destination(self):  # FR-8, FR-9
        r = self.client.post("/api/v1/directions", headers=self.headers, json={
            "mode": "walk", "origin": {"lat": 33.2132, "lng": -97.1481}, "dest_type": "building", "dest_id": "willis"})
        self.assertEqual(r.status_code, 200)
        d = r.json()
        self.assertEqual(d["maneuvers"][-1]["type"], "arrive")
        self.assertEqual(d["destination"]["type"], "building")
        self.assertTrue(d["provider_label"])
        r = self.client.post("/api/v1/directions", headers=self.headers, json={
            "mode": "drive", "origin": {"lat": 33.185, "lng": -97.115}, "dest_type": "point",
            "dest_point": {"lat": 33.2106, "lng": -97.1473, "label": "University Union"}})
        self.assertEqual(r.json()["destination"]["name"], "University Union")
        self.assertEqual(self.client.get("/api/v1/routing").status_code, 200)

    def test_service_error_mapped(self):
        r = self.client.post("/api/v1/recommendations", headers=self.headers,
                             json={"building_id": "nope", "origin": {"lat": 33.1, "lng": -97.1}})
        self.assertEqual(r.status_code, 404)


if __name__ == "__main__":
    unittest.main()

    def test_class_with_impossible_time_is_rejected(self):  # FR-2 (verification fix)
        r = self.client.post("/api/v1/schedule", headers=self.headers,
                             json={"course": "BAD 1", "building_id": "gab", "days": "M", "start": "25:00", "end": "26:00"})
        self.assertEqual(r.status_code, 400)
        self.assertEqual(self.client.get("/api/v1/schedule/next", headers=self.headers).status_code, 200)

    def test_demo_controls_refuse_self_registered_accounts(self):  # TR-67 (verification fix)
        r = self.client.post("/api/v1/auth/register", json={
            "name": "Walk In", "email": "walk.in@my.unt.edu", "password": "password123", "permit": "commuter"})
        self.assertEqual(r.status_code, 201)
        self.assertFalse(r.json()["user"]["demo_controls"])
        mine = {"Authorization": f"Bearer {r.json()['token']}"}
        for path, body in (("/demo/reset", None), ("/demo/game-day", None), ("/demo/check-alerts", None),
                           ("/demo/clock", {"advance_minutes": 5}),
                           ("/demo/lot", {"lot_id": "welch_lot", "mode": "full"}),
                           ("/demo/reports", {"lot_id": "welch_lot"})):
            self.assertEqual(self.client.post(f"/api/v1{path}", headers=mine, json=body).status_code, 403, path)
        self.assertEqual(self.client.get("/api/v1/me", headers=mine).status_code, 200)  # account still there
        self.assertTrue(self.client.get("/api/v1/me", headers=self.headers).json()["demo_controls"])
        r = self.client.post("/api/v1/demo/lot", headers=self.headers, json={"lot_id": "dp_lot", "mode": "full"})
        self.assertEqual((r.status_code, r.json()["status"]), (200, "full"))
        self.client.post("/api/v1/demo/lot", headers=self.headers, json={"lot_id": "dp_lot", "mode": "normal"})

