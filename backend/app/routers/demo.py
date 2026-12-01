"""Demo control panel (TR-67). Only available when DEMO_MODE=true, and only to the seeded demo accounts
and parking administrators (accounts people create themselves get 403)."""

from __future__ import annotations

from datetime import timedelta

from fastapi import APIRouter, Depends

from app import schemas
from app.deps import demo_enabled, demo_user, get_service
from app.services.core import ParkingService

router = APIRouter(prefix="/demo", tags=["demo"], dependencies=[Depends(demo_enabled)])


@router.get("/clock")
def get_clock(svc: ParkingService = Depends(get_service)):
    return svc.clock_info()


@router.post("/clock")
def set_clock(body: schemas.DemoClockIn, user=Depends(demo_user), svc: ParkingService = Depends(get_service)):
    when = body.time.replace(tzinfo=None) if body.time else None
    if body.advance_minutes:
        when = (when or svc.clock.now()) + timedelta(minutes=body.advance_minutes)
    result = svc.demo_set_clock(when, body.speed)
    svc.tick()
    return result


@router.post("/lot")
def demo_lot(body: schemas.DemoLotIn, user=Depends(demo_user), svc: ParkingService = Depends(get_service)):
    result = svc.demo_lot(body.lot_id, body.mode, body.minutes)
    svc.check_alerts()
    return result


@router.post("/game-day")
def game_day(user=Depends(demo_user), svc: ParkingService = Depends(get_service)):
    return svc.demo_game_day(user["id"])


@router.post("/reports")
def demo_reports(body: schemas.DemoReportsIn, user=Depends(demo_user), svc: ParkingService = Depends(get_service)):
    result = svc.demo_simulated_reports(body.lot_id, body.kind, body.count, body.include_spam)
    svc.check_alerts()
    return result


@router.post("/check-alerts")
def check_alerts(user=Depends(demo_user), svc: ParkingService = Depends(get_service)):
    return {"sent": svc.check_alerts()}


@router.post("/reset")
def reset(user=Depends(demo_user), svc: ParkingService = Depends(get_service)):
    svc.demo_reset()
    return {"ok": True, "clock": svc.clock_info()}
