"""Endpoints for logged-in users."""

from __future__ import annotations

from datetime import date
from typing import Any

from fastapi import APIRouter, Depends

from app import schemas
from app.deps import current_user, get_service
from app.services.core import ParkingService

router = APIRouter(tags=["student"])


# -- auth & profile (FR-1, FR-15) --------------------------------------------
@router.post("/auth/login")
def login(body: schemas.LoginIn, svc: ParkingService = Depends(get_service)):
    """Returns `{token, user}`. Send the token as `Authorization: Bearer <token>`."""
    return svc.login(body.email, body.password)


@router.post("/auth/register", status_code=201)
def register(body: schemas.RegisterIn, svc: ParkingService = Depends(get_service)):
    """Create a local account and log in. Returns `{token, user}`."""
    return svc.register(body.name, body.email, body.password, body.permit)


@router.post("/auth/change-password")
def change_password(body: schemas.ChangePasswordIn, user=Depends(current_user),
                    svc: ParkingService = Depends(get_service)):
    svc.change_password(user["id"], body.current_password, body.new_password)
    return {"ok": True}


@router.get("/me")
def me(user: dict[str, Any] = Depends(current_user), svc: ParkingService = Depends(get_service)):
    return svc.public_user(user)


@router.patch("/me")
def update_me(body: schemas.ProfileIn, user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    return svc.update_profile(user["id"], body.model_dump(exclude_unset=True))


# -- recommendations & navigation (FR-6, FR-8, FR-9, FR-11, FR-26) -------------
@router.post("/recommendations")
def recommend(body: schemas.RecommendIn, user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    accessible = body.accessible if body.accessible is not None else bool(user["accessible_routing"])
    arrive = body.arrive_at.replace(tzinfo=None) if body.arrive_at else None
    return svc.recommend(user["permit"], (body.origin.lat, body.origin.lng), body.building_id, accessible,
                         arrive, set(body.exclude_lot_ids))


@router.get("/lots/{lot_id}/alternatives")
def alternatives(lot_id: str, building_id: str | None = None, user=Depends(current_user),
                 svc: ParkingService = Depends(get_service)):
    return svc.alternatives(lot_id, user["permit"], building_id, bool(user["accessible_routing"]))


@router.post("/directions")
def directions(body: schemas.DirectionsIn, user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    accessible = body.accessible if body.accessible is not None else bool(user["accessible_routing"])
    point = (body.dest_point.lat, body.dest_point.lng) if body.dest_point else None
    return svc.directions(body.mode, (body.origin.lat, body.origin.lng), body.dest_type, body.dest_id,
                          accessible, user["id"], point, body.dest_point.label if body.dest_point else None)


# -- schedule (FR-2, FR-24, FR-25) --------------------------------------------
@router.get("/schedule")
def schedule(user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    return svc.classes(user["id"])


@router.post("/schedule")
def add_class(body: schemas.ClassIn, user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    return svc.add_class(user["id"], body.model_dump())


@router.post("/schedule/import-ics")
def import_ics(body: schemas.IcsIn, user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    return svc.import_ics(user["id"], body.ics)


@router.get("/schedule/sample-ics")
def sample_ics(user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    """A demo calendar file to try the import with."""
    return {"ics": svc.sample_ics()}


@router.delete("/schedule/{class_id}")
def delete_class(class_id: int, user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    svc.delete_class(user["id"], class_id)
    return {"ok": True}


@router.get("/schedule/next")
def next_class(user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    nxt = svc.next_class(user["id"])
    return svc._class_out(nxt) if nxt else None


@router.get("/schedule/leave-by")
def leave_by(lat: float | None = None, lng: float | None = None, user=Depends(current_user),
             svc: ParkingService = Depends(get_service)):
    origin = (lat, lng) if lat is not None and lng is not None else None
    return svc.leave_by(user["id"], origin)


@router.get("/schedule/day-plan")
def day_plan(day: date | None = None, user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    return svc.day_plan(user["id"], day)


# -- saved parking & favorites (FR-27, FR-28) -----------------------------------
@router.get("/saved-parking")
def get_saved(user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    return svc.get_saved_parking(user["id"])


@router.post("/saved-parking")
def save(body: schemas.SaveParkingIn, user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    return svc.save_parking(user["id"], body.lat, body.lng, body.lot_id, body.level, body.row, body.note)


@router.delete("/saved-parking")
def clear_saved(user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    svc.clear_saved_parking(user["id"])
    return {"ok": True}


@router.get("/favorites")
def favorites(user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    return svc.favorites(user["id"])


@router.post("/favorites")
def set_favorite(body: schemas.FavoriteIn, user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    return svc.set_favorite(user["id"], body.kind, body.item_id, body.on)


# -- reports (FR-13) ------------------------------------------------------------
@router.post("/reports")
def report(body: schemas.ReportIn, user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    return svc.submit_report(user["id"], body.lot_id, body.kind, body.lat, body.lng, body.demo_skip_location)


# -- notifications (FR-10) --------------------------------------------------------
@router.get("/notifications")
def notifications(unread_only: bool = False, user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    return svc.notifications(user["id"], unread_only)


@router.post("/notifications/read")
def mark_read(body: schemas.MarkReadIn, user=Depends(current_user), svc: ParkingService = Depends(get_service)):
    svc.mark_read(user["id"], body.ids)
    return {"ok": True}
