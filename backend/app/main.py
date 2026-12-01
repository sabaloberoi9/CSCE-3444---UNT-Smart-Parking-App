"""UNT Smart Parking & Navigation API.

Run (from backend/):
    uvicorn app.main:app --reload --host 0.0.0.0 --port 8000
Interactive API docs: http://localhost:8000/docs
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.config import APP_VERSION, DEFAULT_JWT_SECRET, settings
from app.routers import admin, campus, demo, student
from app.services.assets import prepare_in_background
from app.services.core import ParkingService, ServiceError

log = logging.getLogger("unt_parking")


async def _ticker(app: FastAPI) -> None:
    """Advance the simulated feed and check alerts every few seconds (TR-24, TR-41)."""
    while True:
        try:
            await asyncio.to_thread(app.state.service.tick)
        except Exception:  # noqa: BLE001 - keep the loop alive, log the problem
            log.exception("tick failed")
        await asyncio.sleep(settings.tick_seconds)


@asynccontextmanager
async def lifespan(app: FastAPI):
    svc = app.state.service = ParkingService(settings)
    log.warning("Predictions: %s (%s) · Routing: %s", svc.predictor.label, svc.prediction_status,
                svc.router.status)
    if settings.jwt_secret in (DEFAULT_JWT_SECRET, "change-me"):
        log.warning("JWT_SECRET is the built-in demo value. Fine for a class demo on your own Wi-Fi; "
                    "run ./setup.sh (or set JWT_SECRET in backend/.env) before anyone else can reach this API.")
    if settings.auto_prepare and (svc.predictor.method != "two_stage_model"
                                  or (svc.router.network is None and settings.routing_provider in ("auto", "osm"))):
        prepare_in_background(svc)
    task = asyncio.create_task(_ticker(app))
    yield
    task.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await task


app = FastAPI(
    title="UNT Smart Parking & Navigation API",
    version=APP_VERSION,
    description="CSCE 3444 project. All parking data in demo mode is SIMULATED.",
    lifespan=lifespan,
)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])


@app.exception_handler(ServiceError)
async def service_error(_: Request, exc: ServiceError) -> JSONResponse:
    return JSONResponse(status_code=exc.status, content={"detail": exc.message})


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


API_PREFIX = "/api/v1"  # TR-51: versioned API
for r in (campus.router, student.router, admin.router, demo.router):
    app.include_router(r, prefix=API_PREFIX)
