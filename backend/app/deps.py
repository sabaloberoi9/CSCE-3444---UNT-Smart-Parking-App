"""Shared FastAPI dependencies: the service instance and the logged-in user."""

from __future__ import annotations

from typing import Any

import jwt
from fastapi import Depends, HTTPException, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.services.core import ParkingService, ServiceError

bearer = HTTPBearer(auto_error=False)


def get_service(request: Request) -> ParkingService:
    return request.app.state.service


def current_user(
    creds: HTTPAuthorizationCredentials | None = Depends(bearer),
    svc: ParkingService = Depends(get_service),
) -> dict[str, Any]:
    if creds is None:
        raise HTTPException(401, "Log in required")
    try:
        payload = jwt.decode(creds.credentials, svc.settings.jwt_secret, algorithms=["HS256"])
        return svc.get_user(payload["sub"])
    except (jwt.PyJWTError, ServiceError, KeyError) as exc:
        raise HTTPException(401, "Session expired - please log in again") from exc


def admin_user(user: dict[str, Any] = Depends(current_user)) -> dict[str, Any]:
    if user["role"] != "admin":
        raise HTTPException(403, "Parking administrator access required")
    return user


def demo_enabled(svc: ParkingService = Depends(get_service)) -> None:
    if not svc.settings.demo_mode:
        raise HTTPException(404, "Demo mode is off")


def demo_user(user: dict[str, Any] = Depends(current_user),
              svc: ParkingService = Depends(get_service)) -> dict[str, Any]:
    """Demo controls change data for everyone, so only the demo accounts and administrators may use them."""
    if not svc.can_use_demo(user):
        raise HTTPException(403, "The demo controls are only available to the demo accounts")
    return user
