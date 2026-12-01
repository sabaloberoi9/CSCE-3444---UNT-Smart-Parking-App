"""Test defaults: no network calls and no background downloads/training during tests.

The general service and API tests use the straight-line route estimate so their numbers don't depend on
whether data/osm_network.json has been downloaded. tests/test_navigation.py covers the street router
with a small built-in OpenStreetMap sample, and checks the real downloaded network when it exists.
"""

import os

os.environ.setdefault("ROUTING_ONLINE", "false")
os.environ.setdefault("AUTO_PREPARE", "false")
os.environ.setdefault("ROUTING_PROVIDER", "simple")
