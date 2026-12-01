#!/usr/bin/env bash
# One-time backend setup: Python packages, settings file, simulated data, database, trained prediction
# model and the OpenStreetMap street/footpath network used for turn-by-turn directions.
# Run it as  ./setup.sh  (or  bash setup.sh  if you get "Permission denied").
set -euo pipefail
cd "$(dirname "$0")"
python3 -m venv .venv
source .venv/bin/activate
pip install --upgrade pip
pip install -r requirements.txt
# Settings file: copy the example once and give this install its own random login-signing secret
if [ ! -f .env ]; then
  secret=$(python -c "import secrets; print(secrets.token_hex(32))")
  sed "s/^JWT_SECRET=.*/JWT_SECRET=${secret}/" .env.example > .env
  echo "Created backend/.env (settings; edit it to change the demo start time, routing and so on)."
fi
python -m simulation.generate
python -m simulation.seed_db --reset
python -m simulation.train_model
if ! python -m simulation.fetch_osm; then
  echo
  echo "WARNING: could not download the street network right now (no internet?)."
  echo "Directions still work (online routing or estimates). Run this later to get offline streets:"
  echo "  source .venv/bin/activate && python -m simulation.fetch_osm"
fi
echo
echo "Setup done. Check every requirement:   python check_requirements.py"
echo "Start the API:  source .venv/bin/activate && uvicorn app.main:app --reload --host 0.0.0.0 --port 8000"
