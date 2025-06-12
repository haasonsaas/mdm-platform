from fastapi import APIRouter, Depends, HTTPException, Query, BackgroundTasks
from sqlalchemy.orm import Session
from typing import Optional, List
from uuid import UUID
from datetime import datetime

from ..core.database import get_db
from ..schemas.device import (
    DeviceCreate, DeviceUpdate, DeviceResponse, DeviceList, DeviceStats
)
from ..schemas.command import CommandResponse
from ..services.device_service import DeviceService
from ..tasks.device_tasks import update_device_metadata

router = APIRouter(prefix="/devices", tags=["devices"])


@router.post("/register", response_model=DeviceResponse)
async def register_device(
    device_data: DeviceCreate,
    db: Session = Depends(get_db)
):
    """Register a new device or update existing one."""
    device_service = DeviceService(db)
    try:
        device = await device_service.register_device(device_data)
        return device
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/", response_model=DeviceList)
def list_devices(
    platform: Optional[str] = Query(None, description="Filter by platform"),
    is_enrolled: Optional[bool] = Query(None, description="Filter by enrollment status"),
    is_online: Optional[bool] = Query(None, description="Filter by online status"),
    search: Optional[str] = Query(None, description="Search in device ID, name, or model"),
    page: int = Query(1, ge=1, description="Page number"),
    per_page: int = Query(50, ge=1, le=100, description="Items per page"),
    db: Session = Depends(get_db)
):
    """List devices with filtering and pagination."""
    device_service = DeviceService(db)
    
    devices, total = device_service.list_devices(
        platform=platform,
        is_enrolled=is_enrolled,
        is_online=is_online,
        search=search,
        page=page,
        per_page=per_page
    )
    
    return DeviceList(
        devices=devices,
        total=total,
        page=page,
        per_page=per_page,
        has_next=page * per_page < total,
        has_prev=page > 1
    )


@router.get("/{device_id}", response_model=DeviceResponse)
def get_device(
    device_id: UUID,
    db: Session = Depends(get_db)
):
    """Get device by ID."""
    device_service = DeviceService(db)
    device = device_service.get_device(device_id)
    
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    
    return device


@router.put("/{device_id}", response_model=DeviceResponse)
def update_device(
    device_id: UUID,
    update_data: DeviceUpdate,
    db: Session = Depends(get_db)
):
    """Update device."""
    device_service = DeviceService(db)
    device = device_service.update_device(device_id, update_data)
    
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    
    return device


@router.post("/{device_id}/checkin", response_model=DeviceResponse)
async def device_checkin(
    device_id: str,
    checkin_data: dict = None,
    db: Session = Depends(get_db)
):
    """Handle device check-in."""
    device_service = DeviceService(db)
    device = await device_service.checkin_device(device_id, checkin_data)
    
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    
    return device


@router.post("/{device_id}/unenroll")
async def unenroll_device(
    device_id: UUID,
    db: Session = Depends(get_db)
):
    """Unenroll device."""
    device_service = DeviceService(db)
    success = await device_service.unenroll_device(device_id)
    
    if not success:
        raise HTTPException(status_code=404, detail="Device not found")
    
    return {"message": "Device unenrolled successfully"}


@router.post("/{device_id}/push-token")
async def update_push_token(
    device_id: str,
    token_data: dict,
    db: Session = Depends(get_db)
):
    """Update device push notification token."""
    device_service = DeviceService(db)
    
    push_token = token_data.get("push_token")
    push_magic = token_data.get("push_magic")
    
    if not push_token:
        raise HTTPException(status_code=400, detail="push_token is required")
    
    success = await device_service.update_push_token(device_id, push_token, push_magic)
    
    if not success:
        raise HTTPException(status_code=400, detail="Failed to update push token")
    
    return {"message": "Push token updated successfully"}


@router.get("/{device_id}/commands", response_model=List[CommandResponse])
def get_device_commands(
    device_id: UUID,
    status: Optional[str] = Query(None, description="Filter by command status"),
    limit: int = Query(50, ge=1, le=100, description="Maximum commands to return"),
    db: Session = Depends(get_db)
):
    """Get commands for a specific device."""
    device_service = DeviceService(db)
    
    # Convert status string to enum if provided
    command_status = None
    if status:
        try:
            from ..models.command import CommandStatus
            command_status = CommandStatus(status)
        except ValueError:
            raise HTTPException(status_code=400, detail=f"Invalid status: {status}")
    
    commands = device_service.get_device_commands(device_id, command_status, limit)
    return commands


@router.get("/stats/overview", response_model=DeviceStats)
def get_device_stats(db: Session = Depends(get_db)):
    """Get device statistics."""
    device_service = DeviceService(db)
    stats = device_service.get_device_stats()
    return DeviceStats(**stats)


@router.post("/bulk/update")
async def bulk_update_devices(
    device_ids: List[UUID],
    update_data: DeviceUpdate,
    db: Session = Depends(get_db)
):
    """Update multiple devices in bulk."""
    device_service = DeviceService(db)
    updated_count, errors = await device_service.bulk_update_devices(device_ids, update_data)
    
    return {
        "updated_count": updated_count,
        "total_requested": len(device_ids),
        "errors": errors
    }


@router.post("/{device_id}/metadata")
async def update_device_metadata_async(
    device_id: str,
    metadata: dict,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db)
):
    """Update device metadata asynchronously."""
    # Validate device exists
    device_service = DeviceService(db)
    device = device_service.get_device_by_device_id(device_id)
    
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    
    # Queue metadata update task
    background_tasks.add_task(update_device_metadata, device_id, metadata)
    
    return {"message": "Metadata update queued"}


@router.delete("/{device_id}")
async def delete_device(
    device_id: UUID,
    db: Session = Depends(get_db)
):
    """Delete device (admin only)."""
    device_service = DeviceService(db)
    device = device_service.get_device(device_id)
    
    if not device:
        raise HTTPException(status_code=404, detail="Device not found")
    
    # Unenroll first, then mark as deleted
    await device_service.unenroll_device(device_id)
    
    # In a real system, you might soft-delete instead of hard delete
    db.delete(device)
    db.commit()
    
    return {"message": "Device deleted successfully"}


@router.get("/platform/{platform}/stats")
def get_platform_stats(
    platform: str,
    db: Session = Depends(get_db)
):
    """Get statistics for a specific platform."""
    device_service = DeviceService(db)
    
    devices, total = device_service.list_devices(platform=platform, page=1, per_page=1)
    enrolled = len([d for d in devices if d.is_enrolled]) if devices else 0
    online = len([d for d in devices if d.is_online]) if devices else 0
    
    # Get recent activity
    recent_threshold = datetime.utcnow() - timedelta(hours=24)
    recent_devices, _ = device_service.list_devices(
        platform=platform,
        last_seen_after=recent_threshold,
        page=1,
        per_page=1000
    )
    
    return {
        "platform": platform,
        "total_devices": total,
        "enrolled_devices": enrolled,
        "online_devices": online,
        "recent_activity": len(recent_devices),
        "enrollment_rate": (enrolled / total * 100) if total > 0 else 0,
        "online_rate": (online / enrolled * 100) if enrolled > 0 else 0
    }