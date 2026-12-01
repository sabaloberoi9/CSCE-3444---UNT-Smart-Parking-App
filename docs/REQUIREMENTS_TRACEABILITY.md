# Requirements traceability — v2.0 (complete build)

Every functional requirement, where it lives in the code, where you see it in the app, and the automated
tests that check it. Backend paths are under `backend/app/`, mobile paths under `mobile/src/`.

**Status: all 29 functional requirements are Done** (built in the app, backed by the API, and covered by tests).
`backend/check_requirements.py` runs every one of them end to end through the real HTTP API and prints
PASS / FAIL per requirement.

| FR | Requirement | Status | Backend | In the app | Tests |
|---|---|---|---|---|---|
| FR-1 | User Login | Done | `services/security.py` (PBKDF2 hashes, JWT), `core.login / register / change_password`, `POST /auth/login`, `/auth/register`, `/auth/change-password` | Login screen: **Log in / Create account**; Profile → Password; stays logged in, expired session returns to login | `AuthTest` (4), `test_login`, `test_register_and_change_password`, `test_requires_login` |
| FR-2 | Class Schedule Access | Done | `core.classes / add_class / delete_class / import_ics / sample_ics`, `/schedule*`; times must be real 24-hour times | Classes tab: list, add (times checked before saving), remove, **import from calendar** (sample, paste .ics, or link) | `ScheduleTest` (6), `test_schedule_import_sample`, `test_class_with_impossible_time_is_rejected`, `test_stored_bad_class_does_not_break_schedule_or_alerts` |
| FR-3 | Select Destination | Done | `GET /buildings`, `core.search` | Map **From / To** selectors (list, search or tap the map), Park tab destination picker, "My next class" | `test_search_code_room_alias_and_typo`, `test_recommend` |
| FR-4 | Display Parking Lots | Done | `core.lots_view`, `GET /lots` (real OSM outlines) | Map: lot outlines + bubbles with free spaces, status legend | `test_meta_and_lots` |
| FR-5 | Parking Availability | Done | `services/live.py` snapshot (free, %, trend, status) | Bubbles, lot sheet status pill, bar and counts | `test_live_feed_moves_counts` |
| FR-6 | Recommend Best Parking Lot | Done | `core.recommend`, `POST /recommendations` (drive + walk + search time, permit, prediction) | Park tab ranked cards with "Best overall" explanation; Map → *Find parking & directions* | `RecommendationTest` (6), `test_recommend` |
| FR-7 | Parking Prediction | Done | `services/prediction.py` (two stages: gradient boosting for the calendar pattern + a learned live correction; `simulation/train_model.py`), `/lots/{id}/prediction`, `/forecast`, `/outlook`, `/model`; trains itself at start-up if the model file is missing (`services/assets.py`) | Lot sheet: "In 30 min…", **4-hour forecast chart** and a plain-English outlook ("Likely full by about 10:15 AM"); chance of a space on every recommendation; Profile → Parking predictions (method and accuracy) | `PredictionTest` (2), `TwoStagePredictionTest` (5), `FallbackPredictionTest`, `test_events_forecast_bundle`, `test_forecast_is_one_batch_and_matches_single_predictions`, `test_forecast_marks_only_the_closed_hours_unavailable` |
| FR-8 | Navigation | Done | `services/routing.py` + `services/osm_router.py` (offline A* on real OpenStreetMap streets from `simulation/fetch_osm.py`, one-way streets respected; online OSRM, then a labeled estimate, as fallbacks), `POST /directions` (drive) with turn-by-turn maneuvers | Map **Drive** directions to any lot/place; **live navigation** on the Map (`state/NavContext.tsx`, `components/NavigationOverlay.tsx`, `nav/geo.ts`): next turn with distance, time left, ETA, follow-me, re-route when off the route, arrival, *Simulate*; Park tab trip view | `test_drive_directions_to_lot`, `test_recommend`, `tests/test_navigation.py` (14), `mobile/scripts/test-nav.mjs` (11) |
| FR-9 | Walking Directions | Done | `routing.best_entrance`, `POST /directions` (walk) on sidewalks, footpaths and stairs from OpenStreetMap | Map **Walk** directions between any two places with live navigation; trip walk leg after "Save spot & walk"; walk back to car | `test_building_entrances_and_walk_directions`, `test_saved_parking_detects_lot`, `tests/test_navigation.py`, `mobile/scripts/test-nav.mjs` |
| FR-10 | Parking Alerts | Done | `core.check_alerts / notify`, `/notifications`, quiet hours; nearly full = 90%, full = 98% | Alerts tab, phone notifications (in-app banner on Android Expo Go), Profile → Preferences & alerts | `AlertsTest` (2), `test_demo_fill_marks_every_lot_full_at_once` |
| FR-11 | Alternative Parking | Done | `core.alternatives`, `/lots/{id}/alternatives`; alerts include the best alternative | Lot sheet "Find a nearby lot instead"; trip and navigation "Find another lot" when the chosen lot fills (re-routes to the best alternative) | `test_full_lot_drops_in_ranking`, `test_full_favorite_triggers_alert_with_alternative` |
| FR-12 | Real-Time Parking Updates | Done | `live.ingest_event`, `/admin/ingest/events`, simulated feed every 2 s | App refreshes lots every 10 s; "updated" time on each lot | `test_live_feed_moves_counts` |
| FR-13 | Student Parking Feedback | Done | `core.submit_report` (location check, duplicate and rate limits, reliability weighting) | Lot sheet **Report full / I'm leaving** | `ReportsTest` (2), `test_admin_sees_reports_including_rejected` |
| FR-14 | Parking Administration | Done | `core.admin_*`, `recent_reports`, `audit_log`, `/admin/*` (admin role only) | Profile → Parking administration: **Lots** (capacity, notes, close / reserve), **Reports** review, **Audit log** | `AdminAndMiscTest` admin tests, `test_admin_forbidden_for_student`, `test_admin_reports_and_audit` |
| FR-15 | Permit Profile | Done | `core.update_profile`, `PATCH /me` | Profile → Parking pass (also chosen when creating an account) | `ProfileTest` (3), `test_profile_name_update` |
| FR-16 | Permit-Based Lot Filtering | Done | `services/permits.check_permit` used by map, recommendations, alternatives, alerts | Gray lots + "P" bubbles, **My pass only** chip, excluded lots listed with reasons | `PermitRulesTest`, `test_only_valid_lots_recommended` |
| FR-17 | Time-Based Permit Rules | Done | Lot `rules` in `campus.py`, `permits.describe_rules` | Lot sheet **Hours & permits** in plain English; validity changes with the clock | `test_time_based_rule_opens_lot_after_hours`, `RulesSummaryTest` (3) |
| FR-18 | No-Pass Options | Done | `core.no_pass_options`, `/lots/no-pass-options` | Profile → Parking without a pass; "Pay by hour" tag on recommendations | `test_no_pass_gets_pay_by_hour`, `test_no_pass_options_all_valid` |
| FR-19 | Event and Game-Day Restrictions | Done | `events` table, `check_permit`, `core.upcoming_events` (now and the next two weeks), `/events?upcoming=true` | Map **restriction banner**, Profile → Campus events & closures, closed/reserved lots | `test_game_day_reserves_event_lots`, `test_closure_blocks_everyone`, `test_upcoming_events_and_game_day`, `test_upcoming_events_look_two_weeks_ahead` |
| FR-20 | Building Search | Done | `core.search` (name, code, alias, room number, typos) | Map To/From search ("BLB 055", "super pit", "libary"), Park tab search | `test_search_code_room_alias_and_typo` |
| FR-21 | Building Entrances | Done | `campus.py` entrances, `routing.best_entrance` | Building sheet **Entrances** list (♿ marked); entrance marker at the end of walking routes | `test_building_entrances_and_walk_directions`, `test_accessible_uses_accessible_entrance` |
| FR-22 | Campus Points of Interest | Done | `campus.POIS`, `GET /pois` | Map category chips (dining, libraries, bus stops…); tap a place to walk there | `test_poi_filter` |
| FR-23 | Accessible Routing | Done | Accessible entrances, slower walking pace, routes that avoid stairs, lots without accessible spaces excluded | Profile toggle (default) and Park tab toggle; ♿ on walking routes | `test_accessible_uses_accessible_entrance`, `test_building_entrances_and_walk_directions` |
| FR-24 | Leave-By Alerts | Done | `core.leave_by`, leave-by notifications in `check_alerts` | Classes → Next class "Leave by" card; ⏰ alerts | `test_next_class_and_leave_by`, `test_auto_demo_start_leaves_time_before_the_next_class` |
| FR-25 | Multi-Class Day Planning | Done | `core.day_plan` | Classes → Today between classes (ok / tight / not enough time) | `test_day_plan_flags_far_back_to_back` |
| FR-26 | Park-and-Walk Comparison | Done | Ranked options with drive, walk, total and chance of a space | Park tab cards + **sort by Best overall / Shortest walk / Surest space** | `test_ranked_by_score` |
| FR-27 | Save Parked Location | Done | `core.save_parking`, `/saved-parking` | My Car tab (level, row, note, walking navigation back); "I parked here" on routes and trips; "Save spot & walk" when navigation reaches the lot | `test_saved_parking_detects_lot` |
| FR-28 | Favorite Lots and Buildings | Done | `core.favorites / set_favorite`, `/favorites` | ★ on the lot sheet **and the building sheet**; favorite buildings as quick picks; alerts follow favorite lots | `test_favorites_lots_and_buildings` |
| FR-29 | Offline Campus Map | Done | `GET /bundle` (lots, buildings, POIs, events) | Cached bundle + offline banner; WebView caches Leaflet and tiles; **built-in canvas map** draws lots, buildings and routes when the map library can't load | `test_bundle_for_offline` |

## Simulated data requirements

| TR | Where |
|---|---|
| TR-58 simulation program, fixed seed | `simulation/generate.py` (`SEED = 3444`) |
| TR-59 parking history | `simulation/patterns.py`, `data/history.csv` (16 weeks × 15 min × 12 lots) |
| TR-60 live car entries and exits | `LiveParking.simulate_tick`, `simulation/live_feed.py` |
| TR-61 student reports incl. spam | `core.demo_simulated_reports`; admin Reports view shows accepted vs rejected |
| TR-62 test accounts | `data/users.json` (26 accounts) |
| TR-63 class schedules | `data/schedules.json`, sample calendar `core.sample_ics` |
| TR-64 lots and permit rules | `app/campus.py` |
| TR-65 events and closures | `data/events.json` |
| TR-19 phone GPS | `state/AppContext.tsx` (expo-location: permission after login, blue dot with accuracy and heading, high accuracy while navigating), Map locate-me button |
| TR-66 simulated GPS | Profile → My location demo locations (purple dot), home presets, navigation *Simulate* |
| TR-67 demo control panel | `routers/demo.py`, Profile → Demo control panel (clock speed, jump, fill/empty, reports, game day, reset). Demo accounts and admins only (`deps.demo_user`, `core.can_use_demo`); off entirely with `DEMO_MODE=false` |
| TR-52 settings | `app/config.py` reads `backend/.env` (created by `setup.sh` from `.env.example`); shell variables win |
| TR-68 same interfaces as real data | `DATA_SOURCE`, `/admin/ingest/events` |
| TR-69 "Simulated data" label | `StatusBanner` in `components/Chrome.tsx`, `GET /meta` |
| TR-70 model testing | `simulation/train_model.py`, `models/metrics.json`, `GET /model` (train weeks 1–12, test weeks 13–16) |

## Tests

- Backend: **92 tests** in `tests/test_services.py`, `tests/test_api.py` and `tests/test_navigation.py`
  (`python -m pytest` from `backend/`). Two navigation tests check routes on the real campus streets and are
  skipped until `python -m simulation.fetch_osm` has downloaded `data/osm_network.json`.
- End to end: `python check_requirements.py` from `backend/` checks FR-1 to FR-29 through the HTTP API.
- Mobile: `npm run typecheck` type-checks all 25 source files; `npm test` runs the 11 navigation math tests.

## Verification, 2026-11-30

The build was run and checked end to end; these problems were found and fixed in this folder:

| Problem | Fix | Test |
|---|---|---|
| A class with an impossible time (25:00, 09:75) was saved and then broke next class, leave-by, the day plan and the alert loop | `core.add_class` checks for a real 24-hour time; stored bad rows are skipped; the Add class form checks before saving | `test_class_with_impossible_time_is_rejected`, `test_stored_bad_class_does_not_break_schedule_or_alerts` |
| `setup.sh` was not executable | File mode fixed; README notes `bash setup.sh` | – |
| The API never read `backend/.env`, although the README and `.env.example` said to use it | `config.load_env_file`; `setup.sh` creates `.env` with a random `JWT_SECRET` | `test_env_file_is_read_and_real_environment_wins` |
| Demo clock started at 9:40, after Alex's leave-by time for the 10:00 class | `auto` start is 9:15 | `test_auto_demo_start_leaves_time_before_the_next_class` |
| Demo "Fill lot" left 11 of 12 lots at "Nearly full" | Fills completely and stays full until the override ends | `test_demo_fill_marks_every_lot_full_at_once`, `test_demo_filled_lot_stays_full_while_the_feed_runs` |
| Any account, including new sign-ups, could use the demo controls and reset the database | Demo accounts and admins only | `test_demo_controls_only_for_demo_accounts_and_admins`, `test_demo_controls_refuse_self_registered_accounts` |
| Lot outlook took about 1.3 s (one model call per time point) | One model call per forecast (about 50 ms) | `test_forecast_is_one_batch_and_matches_single_predictions` |
| Upcoming events looked only 7 days ahead | 14 days | `test_upcoming_events_look_two_weeks_ahead` |
| App said nearly-full alerts start at 85%; the server uses 90% | Label corrected | – |
| README and this file still described v1.0 | Rewritten for v2.0 | – |

Still to be checked on a phone: GPS, notifications and the navigation screens (they are covered by type-check,
bundle and logic tests, not by a device run), and routes on the downloaded campus streets.

## Future work (not built)

FW-1 Campus Shuttle Integration · FW-2 Sensor and Camera Counts (the ingest endpoint is ready) · FW-3 Personalized
Predictions · FW-4 Night Safe-Walk Routing · UNT single sign-on.
