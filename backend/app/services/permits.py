"""Permit rules engine (FR-15 .. FR-19, TR-33 .. TR-35, TR-38).

One question, used everywhere (map, recommendations, alternatives, alerts):
    "Can permit X park in lot Y at time T?"
Rules live in data (campus.LOTS[*].rules and the events table), not in code.
"""

from __future__ import annotations

import json
from dataclasses import asdict, dataclass
from datetime import datetime, time
from typing import Any

from app.campus import ANY_PERMIT, LOTS_BY_ID, PERMIT_TYPES, PUBLIC


@dataclass
class PermitCheck:
    valid: bool
    reason: str
    requires_payment: bool = False
    hourly_rate: float | None = None
    event_title: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


def _parse_hm(s: str) -> time:
    h, m = s.split(":")
    return time(int(h), int(m))


def _rule_matches_time(rule: dict[str, Any], t: datetime) -> bool:
    if t.weekday() not in rule["days"]:
        return False
    start, end = _parse_hm(rule["start"]), _parse_hm(rule["end"])
    now = t.time()
    if end == time(23, 59):
        return now >= start
    return start <= now < end


def _permit_in_rule(permit: str, rule_permits: list[str]) -> bool:
    if permit == "none":
        return PUBLIC in rule_permits
    return permit in rule_permits or ANY_PERMIT in rule_permits


def active_events(events: list[dict[str, Any]], lot_id: str, t: datetime) -> list[dict[str, Any]]:
    out = []
    for e in events:
        lot_ids = e["lot_ids"] if isinstance(e["lot_ids"], list) else json.loads(e["lot_ids"])
        if lot_id in lot_ids and datetime.fromisoformat(e["start"]) <= t < datetime.fromisoformat(e["end"]):
            out.append(e)
    return out


def check_permit(lot_id: str, permit: str, t: datetime, events: list[dict[str, Any]]) -> PermitCheck:
    if permit not in PERMIT_TYPES:
        return PermitCheck(False, f"Unknown permit type '{permit}'")
    lot = LOTS_BY_ID[lot_id]

    for e in active_events(events, lot_id, t):
        if e["effect"] == "closed":
            return PermitCheck(False, f"Closed: {e['title']}", event_title=e["title"])
        if e["effect"] == "reserved":
            return PermitCheck(False, f"Reserved for {e['title']}", event_title=e["title"])

    for rule in lot["rules"]:
        if _rule_matches_time(rule, t) and _permit_in_rule(permit, rule["permits"]):
            label = "Open to all" if PUBLIC in rule["permits"] else f"Valid for {PERMIT_TYPES[permit]}"
            return PermitCheck(True, label)

    if lot["pay_by_hour"]:
        return PermitCheck(True, f"Pay by hour (${lot['hourly_rate']:.2f}/hr)", requires_payment=True,
                           hourly_rate=lot["hourly_rate"])

    return PermitCheck(False, f"Not valid for {PERMIT_TYPES[permit]} at this time")


_DAY_SETS = {
    (0, 1, 2, 3, 4, 5, 6): "Every day",
    (0, 1, 2, 3, 4): "Mon–Fri",
    (5, 6): "Weekends",
}
_DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"]


def _fmt_time(hm: str) -> str:
    h, m = (int(x) for x in hm.split(":"))
    suffix = "AM" if h < 12 else "PM"
    return f"{h % 12 or 12}:{m:02d} {suffix}"


def _who(permits: list[str]) -> str:
    names = []
    for p in permits:
        if p == ANY_PERMIT:
            names.append("any UNT permit")
        elif p == PUBLIC:
            names.append("visitors")
        else:
            names.append(PERMIT_TYPES.get(p, p))
    return " or ".join(names)


def describe_rules(lot_id: str) -> list[str]:
    """FR-17: plain-English summary of when each pass can park in a lot, for the lot sheet."""
    lot = LOTS_BY_ID[lot_id]
    rules = [dict(r) for r in lot["rules"]]
    merged: list[dict[str, Any]] = []
    for r in rules:
        partner = next((m for m in merged if m["permits"] == r["permits"] and m["days"] == r["days"]
                        and m["end"] == "23:59" and r["start"] == "00:00" and m["start"] != "00:00"), None)
        if partner:
            partner["end"] = r["end"]
            partner["overnight"] = True
        else:
            merged.append(r)
    lines = []
    for r in merged:
        days = _DAY_SETS.get(tuple(r["days"])) or "/".join(_DAY_NAMES[d] for d in r["days"])
        if r["start"] == "00:00" and r["end"] == "23:59":
            when = f"{days}, all day"
        else:
            when = f"{days}, {_fmt_time(r['start'])}–{_fmt_time(r['end'])}"
        who = _who(r["permits"])
        lines.append(f"{who[0].upper()}{who[1:]}: {when}")
    if lot["pay_by_hour"]:
        who = "Anyone else" if lines else "Everyone"
        lines.append(f"{who}: pay by hour (${lot['hourly_rate']:.2f}/hr)")
    if not lines:
        lines.append("No parking rules on file")
    return lines
