"""Request bodies for the API (validated by Pydantic)."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field


class LoginIn(BaseModel):
    email: str
    password: str


class RegisterIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    email: str = Field(min_length=3, max_length=120)
    password: str = Field(min_length=8, max_length=128)
    permit: str = "none"


class ChangePasswordIn(BaseModel):
    current_password: str
    new_password: str = Field(min_length=8, max_length=128)


class Point(BaseModel):
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    label: str | None = None


class NotificationPrefs(BaseModel):
    near_full: bool | None = None
    full: bool | None = None
    leave_by: bool | None = None
    quiet_start: str | None = None
    quiet_end: str | None = None


class ProfileIn(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    permit: str | None = None
    home: Point | None = None
    accessible_routing: bool | None = None
    notifications: NotificationPrefs | None = None


class RecommendIn(BaseModel):
    building_id: str
    origin: Point
    accessible: bool | None = None
    arrive_at: datetime | None = None
    exclude_lot_ids: list[str] = []


class DirectionsIn(BaseModel):
    mode: str = Field(pattern="^(drive|walk)$")
    origin: Point
    dest_type: str = Field(pattern="^(lot|building|saved_parking|point)$")
    dest_id: str | None = None
    dest_point: Point | None = None
    accessible: bool | None = None


class ClassIn(BaseModel):
    course: str
    title: str | None = None
    building_id: str
    room: str | None = None
    days: str
    start: str
    end: str


class IcsIn(BaseModel):
    ics: str


class SaveParkingIn(BaseModel):
    lat: float
    lng: float
    lot_id: str | None = None
    level: str | None = None
    row: str | None = None
    note: str | None = None


class FavoriteIn(BaseModel):
    kind: str = Field(pattern="^(lot|building)$")
    item_id: str
    on: bool = True


class ReportIn(BaseModel):
    lot_id: str
    kind: str = Field(pattern="^(full|leaving)$")
    lat: float | None = None
    lng: float | None = None
    demo_skip_location: bool = False


class MarkReadIn(BaseModel):
    ids: list[int] | None = None


class IngestEventIn(BaseModel):
    lot_id: str
    kind: str = Field(pattern="^(enter|exit)$")
    count: int = Field(default=1, ge=1, le=500)


class AdminLotIn(BaseModel):
    capacity: int | None = None
    note: str | None = None


class AdminEventIn(BaseModel):
    title: str
    type: str = "closure"
    effect: str = Field(pattern="^(closed|reserved)$")
    lot_ids: list[str]
    start: datetime
    end: datetime


class DemoClockIn(BaseModel):
    time: datetime | None = None
    speed: float | None = Field(default=None, ge=0, le=600)
    advance_minutes: float | None = None


class DemoLotIn(BaseModel):
    lot_id: str
    mode: str = Field(pattern="^(full|empty|normal)$")
    minutes: int = Field(default=60, ge=1, le=24 * 60)


class DemoReportsIn(BaseModel):
    lot_id: str
    kind: str = Field(default="full", pattern="^(full|leaving)$")
    count: int = Field(default=3, ge=1, le=20)
    include_spam: bool = True
