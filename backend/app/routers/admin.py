"""Parking administration (FR-14, FR-19) and data ingestion (FR-12, TR-60, TR-68)."""

from __future__ import annotations

from fastapi import APIRouter, Depends

from app import schemas
from app.deps import admin_user, get_service
from app.services.core import ParkingService

router = APIRouter(prefix="/admin", tags=["admin"])


@router.patch("/lots/{lot_id}")
def update_lot(lot_id: str, body: schemas.AdminLotIn, admin=Depends(admin_user),
               svc: ParkingService = Depends(get_service)):
    return svc.admin_update_lot(admin["id"], lot_id, body.capacity, body.note)


@router.post("/events")
def create_event(body: schemas.AdminEventIn, admin=Depends(admin_user), svc: ParkingService = Depends(get_service)):
    data = body.model_dump()
    data["start"] = body.start.replace(tzinfo=None).isoformat()
    data["end"] = body.end.replace(tzinfo=None).isoformat()
    return svc.admin_create_event(admin["id"], data)


@router.delete("/events/{event_id}")
def delete_event(event_id: str, admin=Depends(admin_user), svc: ParkingService = Depends(get_service)):
    svc.admin_delete_event(admin["id"], event_id)
    return {"ok": True}


@router.get("/audit-log")
def audit(admin=Depends(admin_user), svc: ParkingService = Depends(get_service)):
    return svc.audit_log()


@router.get("/reports")
def reports(admin=Depends(admin_user), svc: ParkingService = Depends(get_service)):
    """Recent student reports (FR-13), including ones rejected by the spam checks."""
    return svc.recent_reports()


@router.post("/ingest/events")
def ingest(body: schemas.IngestEventIn, admin=Depends(admin_user), svc: ParkingService = Depends(get_service)):
    """Same entry point a real gate counter / camera integration would call."""
    svc._require_lot(body.lot_id)
    svc.live.ingest_event(body.lot_id, body.kind, body.count, svc.clock.now())
    return svc.availability(body.lot_id)
