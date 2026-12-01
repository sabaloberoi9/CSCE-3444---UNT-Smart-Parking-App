"""Simulated clock (TR-67). The demo panel can jump to a time or fast-forward.

All app logic reads time from here, never from datetime.now(), so alerts,
predictions and permit rules follow the demo clock.
"""

from __future__ import annotations

import threading
import time
from datetime import datetime, timedelta


class SimClock:
    def __init__(self, start: datetime | None = None, speed: float = 1.0) -> None:
        self._lock = threading.Lock()
        self._anchor_sim = start or datetime.now().replace(microsecond=0)
        self._anchor_real = time.monotonic()
        self._speed = speed

    def now(self) -> datetime:
        with self._lock:
            elapsed = time.monotonic() - self._anchor_real
            return (self._anchor_sim + timedelta(seconds=elapsed * self._speed)).replace(microsecond=0)

    @property
    def speed(self) -> float:
        return self._speed

    def set(self, when: datetime | None = None, speed: float | None = None) -> None:
        current = self.now()
        with self._lock:
            self._anchor_sim = when or current
            self._anchor_real = time.monotonic()
            if speed is not None:
                self._speed = max(0.0, min(600.0, speed))

    def advance(self, minutes: float) -> None:
        self.set(self.now() + timedelta(minutes=minutes))
