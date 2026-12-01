"""Public campus data: lots, availability, predictions, buildings, search, POIs."""

from __future__ import annotations

from datetime import datetime

from fastapi import APIRouter, Depends

from app.campus import PERMIT_TYPES
from app.config import APP_VERSION
from app.deps import get_service
from app.services.core import ParkingService, model_metrics

router = APIRouter(tags=["campus"])


@router.get("/meta")
def meta(svc: ParkingService = Depends(get_service)):
    """TR-69: the app shows a 'Simulated data' label when demo_mode is true."""
    return {
        "app": "UNT Smart Parking & Navigation",
        "version": APP_VERSION,
        "demo_mode": svc.settings.demo_mode,
        "data_source": svc.settings.data_source,
        "prediction_method": svc.predictor.method,
        "prediction_label": svc.predictor.label,
        "prediction_status": svc.prediction_status,
        "routing_provider": svc.settings.routing_provider,
        "routing": svc.router.info(),
        "clock": svc.clock_info(),
    }


@router.get("/permit-types")
def permit_types():
    return PERMIT_TYPES


@router.get("/lots")
def lots(permit: str | None = None, svc: ParkingService = Depends(get_service)):
    """FR-4, FR-5, FR-16: every lot with live availability; permit validity if `permit` is given."""
    return svc.lots_view(permit)


@router.get("/lots/no-pass-options")
def no_pass(svc: ParkingService = Depends(get_service)):
    """FR-18"""
    return svc.no_pass_options()


@router.get("/lots/{lot_id}/availability")
def availability(lot_id: str, svc: ParkingService = Depends(get_service)):
    svc._require_lot(lot_id)
    return svc.availability(lot_id)


@router.get("/lots/{lot_id}/prediction")
def prediction(lot_id: str, at: datetime | None = None, svc: ParkingService = Depends(get_service)):
    """FR-7"""
    return svc.predict_lot(lot_id, at or svc.clock.now())


@router.get("/lots/{lot_id}/forecast")
def forecast(lot_id: str, hours: int = 4, svc: ParkingService = Depends(get_service)):
    """FR-7: predicted occupancy every 30 minutes."""
    return svc.lot_forecast(lot_id, max(1, min(hours, 12)))


@router.get("/lots/{lot_id}/outlook")
def outlook(lot_id: str, hours: int = 6, svc: ParkingService = Depends(get_service)):
    """FR-7: when the lot is likely to fill or free up, busiest time, and a plain-English summary."""
    return svc.lot_outlook(lot_id, max(1, min(hours, 12)))


@router.get("/buildings")
def buildings(svc: ParkingService = Depends(get_service)):
    return svc.buildings()


@router.get("/search")
def search(q: str, svc: ParkingService = Depends(get_service)):
    """FR-20"""
    return svc.search(q)


@router.get("/pois")
def pois(category: str | None = None, svc: ParkingService = Depends(get_service)):
    """FR-22"""
    return svc.pois(category)


@router.get("/events")
def events(upcoming: bool = False, svc: ParkingService = Depends(get_service)):
    """FR-19. `upcoming=true` returns only events happening now or in the next 7 days."""
    return svc.upcoming_events() if upcoming else svc.events()


@router.get("/bundle")
def bundle(permit: str | None = None, svc: ParkingService = Depends(get_service)):
    """FR-29: offline cache bundle."""
    return svc.bundle(permit)


@router.get("/model/metrics")
def metrics(svc: ParkingService = Depends(get_service)):
    """TR-70"""
    return model_metrics(svc.settings.model_path.parent / "metrics.json") or {"message": "Model not trained yet"}


@router.get("/model")
def model(svc: ParkingService = Depends(get_service)):
    """FR-7, TR-70: which prediction model is serving, how it works, and its held-out accuracy."""
    return svc.model_info()


@router.get("/routing")
def routing(svc: ParkingService = Depends(get_service)):
    """FR-8, FR-9: which routing provider is active and how much street data is loaded."""
    return svc.router.info()
