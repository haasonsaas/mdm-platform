from fastapi import APIRouter, Depends, HTTPException, Query, BackgroundTasks
from sqlalchemy.orm import Session
from typing import Optional, List
from uuid import UUID

from ..core.database import get_db
from ..schemas.queue import (
    QueueCreate, QueueUpdate, QueueResponse, QueueList, QueueStats,
    QueueMembershipCreate, QueueMembershipResponse
)
from ..schemas.device import DeviceResponse
from ..schemas.command import CommandResponse
from ..services.queue_service import QueueService
from ..tasks.command_tasks import process_command_queue

router = APIRouter(prefix="/queues", tags=["queues"])


@router.post("/", response_model=QueueResponse)
def create_queue(
    queue_data: QueueCreate,
    db: Session = Depends(get_db)
):
    """Create a new command queue."""
    queue_service = QueueService(db)
    try:
        queue = queue_service.create_queue(queue_data)
        return queue
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/", response_model=QueueList)
def list_queues(
    is_active: Optional[bool] = Query(None, description="Filter by active status"),
    page: int = Query(1, ge=1, description="Page number"),
    per_page: int = Query(50, ge=1, le=100, description="Items per page"),
    db: Session = Depends(get_db)
):
    """List queues with filtering and pagination."""
    queue_service = QueueService(db)
    
    queues, total = queue_service.list_queues(
        is_active=is_active,
        page=page,
        per_page=per_page
    )
    
    return QueueList(
        queues=queues,
        total=total,
        page=page,
        per_page=per_page,
        has_next=page * per_page < total,
        has_prev=page > 1
    )


@router.get("/{queue_id}", response_model=QueueResponse)
def get_queue(
    queue_id: UUID,
    db: Session = Depends(get_db)
):
    """Get queue by ID."""
    queue_service = QueueService(db)
    queue = queue_service.get_queue(queue_id)
    
    if not queue:
        raise HTTPException(status_code=404, detail="Queue not found")
    
    return queue


@router.put("/{queue_id}", response_model=QueueResponse)
def update_queue(
    queue_id: UUID,
    update_data: QueueUpdate,
    db: Session = Depends(get_db)
):
    """Update queue configuration."""
    queue_service = QueueService(db)
    queue = queue_service.update_queue(queue_id, update_data)
    
    if not queue:
        raise HTTPException(status_code=404, detail="Queue not found")
    
    return queue


@router.delete("/{queue_id}")
def delete_queue(
    queue_id: UUID,
    db: Session = Depends(get_db)
):
    """Delete queue and all its memberships."""
    queue_service = QueueService(db)
    success = queue_service.delete_queue(queue_id)
    
    if not success:
        raise HTTPException(status_code=404, detail="Queue not found")
    
    return {"message": "Queue deleted successfully"}


@router.post("/{queue_id}/devices", response_model=QueueMembershipResponse)
def add_device_to_queue(
    queue_id: UUID,
    membership_data: QueueMembershipCreate,
    db: Session = Depends(get_db)
):
    """Add device to queue."""
    queue_service = QueueService(db)
    try:
        membership = queue_service.add_device_to_queue(queue_id, membership_data)
        return membership
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/{queue_id}/devices/{device_id}")
def remove_device_from_queue(
    queue_id: UUID,
    device_id: UUID,
    db: Session = Depends(get_db)
):
    """Remove device from queue."""
    queue_service = QueueService(db)
    success = queue_service.remove_device_from_queue(queue_id, device_id)
    
    if not success:
        raise HTTPException(status_code=404, detail="Device not found in queue")
    
    return {"message": "Device removed from queue successfully"}


@router.get("/{queue_id}/devices")
def get_queue_devices(
    queue_id: UUID,
    is_active: Optional[bool] = Query(None, description="Filter by membership status"),
    page: int = Query(1, ge=1, description="Page number"),
    per_page: int = Query(50, ge=1, le=100, description="Items per page"),
    db: Session = Depends(get_db)
):
    """Get devices in a queue."""
    queue_service = QueueService(db)
    
    devices, total = queue_service.get_queue_devices(
        queue_id=queue_id,
        is_active=is_active,
        page=page,
        per_page=per_page
    )
    
    return {
        "devices": devices,
        "total": total,
        "page": page,
        "per_page": per_page,
        "has_next": page * per_page < total,
        "has_prev": page > 1
    }


@router.get("/{queue_id}/commands")
async def get_queue_commands(
    queue_id: UUID,
    limit: int = Query(50, ge=1, le=100, description="Maximum commands to return"),
    db: Session = Depends(get_db)
):
    """Get next commands to be processed in queue."""
    queue_service = QueueService(db)
    
    # Verify queue exists
    queue = queue_service.get_queue(queue_id)
    if not queue:
        raise HTTPException(status_code=404, detail="Queue not found")
    
    commands = await queue_service.get_next_commands_for_queue(queue_id, limit)
    
    return {
        "queue_id": str(queue_id),
        "queue_name": queue.name,
        "commands": commands,
        "count": len(commands)
    }


@router.post("/{queue_id}/process")
async def process_queue(
    queue_id: UUID,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db)
):
    """Manually trigger queue processing."""
    queue_service = QueueService(db)
    
    # Verify queue exists and is active
    queue = queue_service.get_queue(queue_id)
    if not queue:
        raise HTTPException(status_code=404, detail="Queue not found")
    
    if not queue.is_active:
        raise HTTPException(status_code=400, detail="Queue is not active")
    
    # Queue processing task
    background_tasks.add_task(process_command_queue, str(queue_id))
    
    return {
        "message": "Queue processing initiated",
        "queue_id": str(queue_id),
        "queue_name": queue.name
    }


@router.get("/{queue_id}/performance")
def get_queue_performance(
    queue_id: UUID,
    db: Session = Depends(get_db)
):
    """Get detailed performance metrics for a queue."""
    queue_service = QueueService(db)
    
    # Verify queue exists
    queue = queue_service.get_queue(queue_id)
    if not queue:
        raise HTTPException(status_code=404, detail="Queue not found")
    
    metrics = queue_service.get_queue_performance_metrics(queue_id)
    
    return metrics


@router.get("/stats/overview", response_model=QueueStats)
def get_queue_stats(db: Session = Depends(get_db)):
    """Get queue statistics overview."""
    queue_service = QueueService(db)
    stats = queue_service.get_queue_stats()
    return QueueStats(**stats)


@router.post("/{queue_id}/pause")
def pause_queue(
    queue_id: UUID,
    db: Session = Depends(get_db)
):
    """Pause queue processing."""
    queue_service = QueueService(db)
    
    queue = queue_service.get_queue(queue_id)
    if not queue:
        raise HTTPException(status_code=404, detail="Queue not found")
    
    queue.is_active = False
    db.commit()
    
    return {
        "message": "Queue paused",
        "queue_id": str(queue_id),
        "queue_name": queue.name
    }


@router.post("/{queue_id}/resume")
def resume_queue(
    queue_id: UUID,
    db: Session = Depends(get_db)
):
    """Resume queue processing."""
    queue_service = QueueService(db)
    
    queue = queue_service.get_queue(queue_id)
    if not queue:
        raise HTTPException(status_code=404, detail="Queue not found")
    
    queue.is_active = True
    db.commit()
    
    return {
        "message": "Queue resumed",
        "queue_id": str(queue_id),
        "queue_name": queue.name
    }


@router.get("/{queue_id}/status")
async def get_queue_status(
    queue_id: UUID,
    db: Session = Depends(get_db)
):
    """Get current queue status and processing info."""
    queue_service = QueueService(db)
    
    queue = queue_service.get_queue(queue_id)
    if not queue:
        raise HTTPException(status_code=404, detail="Queue not found")
    
    # Get pending commands count
    pending_commands = await queue_service.get_next_commands_for_queue(queue_id, limit=1000)
    pending_count = len(pending_commands)
    
    # Get device count
    devices, device_total = queue_service.get_queue_devices(queue_id, is_active=True, page=1, per_page=1)
    
    status = {
        "queue_id": str(queue_id),
        "queue_name": queue.name,
        "is_active": queue.is_active,
        "pending_commands": pending_count,
        "total_devices": device_total,
        "last_processed": queue.last_processed_at.isoformat() if queue.last_processed_at else None,
        "total_processed": queue.total_commands_processed,
        "total_failed": queue.total_commands_failed,
        "success_rate": queue.success_rate,
        "configuration": {
            "max_concurrent": queue.max_concurrent_commands,
            "batch_size": queue.batch_size,
            "processing_interval": queue.processing_interval_seconds
        }
    }
    
    return status


@router.post("/bulk/process")
async def process_all_queues(background_tasks: BackgroundTasks):
    """Manually trigger processing of all active queues."""
    from ..tasks.command_tasks import process_all_queues
    
    background_tasks.add_task(process_all_queues)
    
    return {"message": "All queue processing initiated"}


@router.get("/by-name/{queue_name}", response_model=QueueResponse)
def get_queue_by_name(
    queue_name: str,
    db: Session = Depends(get_db)
):
    """Get queue by name."""
    queue_service = QueueService(db)
    queue = queue_service.get_queue_by_name(queue_name)
    
    if not queue:
        raise HTTPException(status_code=404, detail="Queue not found")
    
    return queue


@router.post("/{queue_id}/test")
async def test_queue_filters(
    queue_id: UUID,
    db: Session = Depends(get_db)
):
    """Test queue filters to see which commands would be processed."""
    queue_service = QueueService(db)
    
    queue = queue_service.get_queue(queue_id)
    if not queue:
        raise HTTPException(status_code=404, detail="Queue not found")
    
    # Get commands that would be processed (without actually processing)
    test_commands = await queue_service.get_next_commands_for_queue(queue_id, limit=100)
    
    # Group by device and command type for analysis
    analysis = {
        "total_commands": len(test_commands),
        "by_device": {},
        "by_type": {},
        "by_priority": {}
    }
    
    for command in test_commands:
        # By device
        device_id = str(command.device_id)
        if device_id not in analysis["by_device"]:
            analysis["by_device"][device_id] = 0
        analysis["by_device"][device_id] += 1
        
        # By type
        cmd_type = command.command_type
        if cmd_type not in analysis["by_type"]:
            analysis["by_type"][cmd_type] = 0
        analysis["by_type"][cmd_type] += 1
        
        # By priority
        priority = command.priority.value
        if priority not in analysis["by_priority"]:
            analysis["by_priority"][priority] = 0
        analysis["by_priority"][priority] += 1
    
    return {
        "queue_id": str(queue_id),
        "queue_name": queue.name,
        "filter_analysis": analysis,
        "sample_commands": test_commands[:10]  # Return first 10 as samples
    }