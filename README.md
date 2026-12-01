# UNT Smart Parking & Navigation — v2.0 (complete build)

A mobile app that helps UNT students find a parking lot their pass allows, see how full it is and will be, get
turn-by-turn directions there, and walk to class. React Native (Expo SDK 57) app + Python FastAPI backend + a
trained prediction model. **All parking data is simulated** for testing and demos (see
`docs/REQUIREMENTS_TRACEABILITY.md`).

This folder, `unt-parking-app-complete`, is the current build: **all 29 functional requirements (FR-1 to FR-29)
are built**. It was built from v1.0 (`unt-parking-app-final`), which is left unchanged, and adds phone GPS,
routing on real OpenStreetMap streets, live turn-by-turn navigation and a two-stage prediction model.

## Run it

You need two Terminal windows, and your phone on the same Wi-Fi as your Mac. Note the space at the end of
`"UNT Parking App "` — keep the quotes.

**Terminal 1, the backend** (Python 3.10+):

```bash
cd ~/Desktop/"UNT Parking App "/unt-parking-app-complete/backend
./setup.sh                  # first time only (needs internet): see below
source .venv/bin/activate
python check_requirements.py        # optional: checks FR-1 to FR-29 through the API, should end "29 of 29"
uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
```

`./setup.sh` installs the Python packages, writes `backend/.env` (settings, with a random login secret), makes
the simulated data and database, trains the prediction model (about 20 seconds) and downloads the streets and
footpaths around campus for directions.

API docs: http://localhost:8000/docs · Run the tests: `python -m pytest` · Reset the database: `python -m simulation.seed_db --reset`

**Terminal 2, the app:**

```bash
cd ~/Desktop/"UNT Parking App "/unt-parking-app-complete/mobile
npm install                 # first time only
npx expo start
```

Scan the QR code with Expo Go. Log in with a demo account (password `demo1234`) or create your own. The app asks
for location permission after you log in; allow it to see the blue GPS dot, or pick a demo location in
**Profile → My location**.

**If something goes wrong**

- *`./setup.sh: Permission denied`*: run `chmod +x setup.sh` once, or use `bash setup.sh`.
- *`uvicorn: command not found`*: you skipped `source .venv/bin/activate`, or `./setup.sh` didn't finish. Don't
  rename or move this folder after setup: the Python environment remembers its path. If you do, delete
  `backend/.venv` and run `./setup.sh` again.
- *"Can't reach the server"*: run `ipconfig getifaddr en0`, then put `EXPO_PUBLIC_API_URL=http://<that-ip>:8000`
  in `mobile/.env` and restart `npx expo start`.
- *Routes say "Estimated (no street data)"*: the street download didn't finish (no internet during setup). Run
  `source .venv/bin/activate && python -m simulation.fetch_osm`, then restart the API. The API also retries the
  download by itself each time it starts.
- *Map is blank on first launch with no internet*: the app switches to its built-in offline map (lots, buildings
  and routes, no street tiles). Once you've been online, map tiles you viewed are cached.
- *The Classes tab says "You should leave now" before the demo has started*: the demo clock has been running
  since the API started. **Profile → Demo control panel → Reset all demo data** puts it back to 9:15 AM.

## Demo accounts (password `demo1234`)

| Account | Shows |
|---|---|
| `alex.commuter@demo.local` | Commuter pass, classes, favorite lots, leave-by alerts |
| `riley.resident@demo.local` | Resident pass |
| `morgan.faculty@demo.local` | Faculty/Staff pass |
| `sam.garage@demo.local` | Garage permit |
| `casey.visitor@demo.local` | No pass: visitor and pay-by-hour parking |
| `pat.admin@demo.local` | Parking administrator tools |

The **Demo control panel** (clock, fill a lot, game day, reset) is shown to these demo accounts and to
administrators only. Accounts you create in the app are ordinary users: they don't see the panel and the server
refuses demo requests from them, so nobody trying the app can reset everyone's data.

## What's in the app

| Tab | What you can do | FRs |
|---|---|---|
| **Map** | Live lots colored by status (gray = not valid for your pass), your position as a blue dot with an accuracy circle and heading (purple when it is a demo location), and a locate-me button. **From / To** selectors with search (codes, rooms like "BLB 055", typos), swap, and a **Drive / Walk** switch. *Find parking & directions* ranks lots; walking or driving directions draw on the map along real streets and paths. **Live navigation** shows the next turn with its distance, time left and ETA, follows you, re-routes if you leave the route and detects arrival. Tap a lot for status, 4-hour forecast, outlook ("Likely full by about 10:15 AM"), permit hours, favorite, reports and alternatives. Tap a building for entrances (♿), favorite, *Find parking* or *Walk here*. Category chips show dining, libraries, bus stops and more. A banner shows game days and closures. | 3–9, 11–13, 16, 17, 19–23, 28, 29 |
| **Park** | Ranked lots for your destination and pass, comparing drive, walk, total time and chance of a space. Sort by best overall, shortest walk or surest space. Trip view with drive and walk legs, *Start navigation*, *Simulate the drive and walk*, *I parked here*, and *Find another lot* if your lot fills up. | 6–9, 11, 23, 26 |
| **Classes** | Your schedule, the next class with a **Leave by** time, today's walks between classes, add or remove classes, and **import from a calendar** (.ics sample, paste or link). | 2, 24, 25 |
| **My Car** | Save where you parked (level, row, note) and get walking navigation back to it. | 27 |
| **Alerts** | Favorite lot nearly full (90%) or full (with the best alternative) and leave-by reminders, as phone notifications or an in-app banner. | 10, 11, 24 |
| **Profile** | Name, parking pass, home, accessibility and alert switches, quiet hours, location (phone GPS or a demo location), prediction model and its accuracy, parking without a pass, campus events for the next two weeks, change password, demo control panel, and for admins: lot capacities and notes, closures and event reservations, report review and audit log. | 1, 7, 10, 14, 15, 18, 19, 23 |

## A 6-minute demo

1. Log in as **Alex**. The purple banner says the data is simulated and shows the demo clock, which starts at
   9:15 AM on a weekday.
2. **Classes:** the next class (PSCI 1040 at 10:00) shows *Leave by* about 9:36 with the drive, parking and walk
   breakdown. About six minutes after the API starts, a leave-by alert arrives on the **Alerts** tab.
3. **Map:** tap *To*, type `gab`, pick General Academic Building, keep **Drive**, tap *Find parking & directions*.
   The **Park** tab ranks valid lots. Try the sort control, then *Go here*.
4. Tap *Simulate the drive and walk*. The **Map** shows the next turn, distance, time left and ETA while a purple
   dot drives the route. At the lot, tap *Save spot & walk to …*; the walk continues to the building entrance.
   *End* stops navigation.
5. Tap the **Welch Street Lot**: look at the forecast, the outlook and *Hours & permits*. It is already starred
   (★) for Alex, so alerts follow it.
6. **Profile → Demo control panel:** pick Welch (or any lot you starred), tap *Fill lot*. It turns red at once and
   an alert says it is full and suggests another lot (FR-10, FR-11). Tap *Start game day* to see the restriction
   banner and reserved lots (FR-19).
7. **My Car:** *Walk back to my car*, then *Start walking navigation* or *Simulate the walk*.
8. Log in as **Casey** to see pay-by-hour options, then **Pat** to close a lot, review student reports (including
   the spam that was rejected) and read the audit log.

Away from campus, pick a demo location in **Profile → My location** before step 3.

## Settings

The API reads `backend/.env` when it starts (`./setup.sh` creates it from `backend/.env.example`). A variable set
in the shell wins over the file. The ones you are most likely to change:

| Setting | Default | What it does |
|---|---|---|
| `DEMO_START` | `auto` | Demo clock start. `auto` = today (or the next weekday) at 9:15 AM, `now` = real time, or a time such as `2026-09-21T09:50`. |
| `DEMO_MODE` | `true` | Simulated data, the "Simulated data" label and the demo control panel. Set `false` to switch the demo controls off. |
| `ROUTING_PROVIDER` | `auto` | `auto` = offline OpenStreetMap streets, then online OSRM, then a straight-line estimate. `osm`, `osrm` and `simple` force one of them. |
| `ROUTING_ONLINE` | `true` | Allow the online routing fallback for trips that start outside the downloaded area. |
| `JWT_SECRET` | random | Signs logins. `./setup.sh` generates one; keep `backend/.env` out of Git (it already is ignored). |

## Layout

```
backend/
  setup.sh, requirements.txt, .env.example      one-time setup, packages, settings
  check_requirements.py                         end-to-end check of FR-1 .. FR-29 through the API
  app/main.py, config.py, deps.py, schemas.py, campus.py   app setup, settings, login check, request shapes, campus data
  app/routers/      campus.py (public data) · student.py (auth, profile, trips, schedule, car, reports, alerts)
                    admin.py · demo.py
  app/services/     core.py (all app logic) · permits.py · live.py · prediction.py · features.py
                    routing.py · osm_router.py (street and footpath routing) · assets.py (model and street
                    data prepared at start-up if missing) · db.py · security.py · clock.py · geo.py
  simulation/       generate.py · patterns.py · seed_db.py · train_model.py · fetch_osm.py · live_feed.py
  tests/            test_services.py · test_api.py · test_navigation.py (92 tests; 2 need the street download)
mobile/
  App.tsx           login gate + six tabs
  src/api/          client.ts (every API call) · types.ts
  src/state/        AppContext.tsx (session, lots, GPS, trip, favorites, offline cache) · NavContext.tsx (navigation)
  src/nav/          geo.ts (route progress, next turn, off-route, arrival)
  src/screens/      Login · Map · Plan (Park) · Schedule (Classes) · Parked (My Car) · Alerts · Profile
  src/components/   ui.tsx (Switch, Segmented, Chip, Card…) · CampusMap.tsx · MapSheets.tsx · PlacePicker.tsx
                    NavigationOverlay.tsx · ForecastChart.tsx · Chrome.tsx (banner + tab bar)
  scripts/          test-nav.mjs (11 navigation tests: npm test)
docs/REQUIREMENTS_TRACEABILITY.md   every FR → code → screen → tests
```

## Checking it works

- `python check_requirements.py` (in `backend/`, environment active): FR-1 to FR-29 through the real API on a
  throw-away database. It also says if the prediction model or the street data is missing.
- `python -m pytest` (in `backend/`): 92 tests. Two of them check routes on the real campus streets and are
  skipped until `data/osm_network.json` has been downloaded.
- `npm run typecheck` and `npm test` (in `mobile/`): TypeScript check and the navigation math tests.

## Prediction model

A gradient-boosting model learns each lot's calendar pattern from 16 weeks of simulated history; a second,
learned stage carries forward how different today is from normal and the 15-minute trend. On the held-out weeks
13–16 the average error is 7.4 spaces at 15 minutes, 9.1 at 30 and 11.5 at 60, against 33.2 for the historical
average at 30 minutes. The model trains itself when the API starts if `models/occupancy_model.joblib` is missing.
**Profile → Parking predictions** shows these numbers in the app.

Simplified for the class demo: SQLite instead of PostgreSQL/PostGIS, polling instead of WebSockets, local
accounts instead of UNT single sign-on, no live traffic. Building and lot positions and the street network come
from OpenStreetMap; building entrances, capacities, permit rules and counts are simulated.
