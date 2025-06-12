from fastapi import APIRouter, Depends, HTTPException, Query, BackgroundTasks
from sqlalchemy.orm import Session
from typing import Optional, List, Dict, Any
from uuid import UUID
from datetime import datetime

from ..core.database import get_db
from ..schemas.command import (
    CommandCreate, CommandUpdate, CommandResponse, CommandList, CommandStats,
    BulkCommandCreate, BulkCommandResponse, CommandExecutionResponse
)
from ..services.command_service import CommandService
from ..tasks.command_tasks import send_command_task

router = APIRouter(prefix="/commands", tags=["commands"])


@router.post("/", response_model=CommandResponse)
async def create_command(
    command_data: CommandCreate,
    db: Session = Depends(get_db)
):
    """Create a new command."""
    command_service = CommandService(db)
    try:
        command = await command_service.create_command(command_data)
        return command
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.post("/bulk", response_model=BulkCommandResponse)
async def create_bulk_commands(
    bulk_data: BulkCommandCreate,
    db: Session = Depends(get_db)
):
    """Create commands for multiple devices."""
    command_service = CommandService(db)
    try:
        created_commands, failed_devices = await command_service.create_bulk_commands(bulk_data)
        
        return BulkCommandResponse(
            created_commands=[cmd.id for cmd in created_commands],
            failed_devices=failed_devices,
            total_created=len(created_commands),
            total_failed=len(failed_devices)
        )
    except Exception as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.get("/", response_model=CommandList)
def list_commands(
    device_id: Optional[UUID] = Query(None, description="Filter by device ID"),
    status: Optional[str] = Query(None, description="Filter by command status"),
    command_type: Optional[str] = Query(None, description="Filter by command type"),
    priority: Optional[str] = Query(None, description="Filter by priority"),
    correlation_id: Optional[str] = Query(None, description="Filter by correlation ID"),
    created_after: Optional[datetime] = Query(None, description="Filter by creation date"),
    page: int = Query(1, ge=1, description="Page number"),
    per_page: int = Query(50, ge=1, le=100, description="Items per page"),
    db: Session = Depends(get_db)
):
    """List commands with filtering and pagination."""
    command_service = CommandService(db)
    
    # Convert string enums to enum objects
    command_status = None
    command_priority = None
    
    if status:
        try:
            from ..models.command import CommandStatus
            command_status = CommandStatus(status)
        except ValueError:
            raise HTTPException(status_code=400, detail=f"Invalid status: {status}")
    
    if priority:
        try:
            from ..models.command import CommandPriority
            command_priority = CommandPriority(priority)
        except ValueError:
            raise HTTPException(status_code=400, detail=f"Invalid priority: {priority}")
    
    commands, total = command_service.list_commands(
        device_id=device_id,
        status=command_status,
        command_type=command_type,
        priority=command_priority,
        created_after=created_after,
        correlation_id=correlation_id,
        page=page,
        per_page=per_page
    )
    
    return CommandList(
        commands=commands,
        total=total,
        page=page,
        per_page=per_page,
        has_next=page * per_page < total,
        has_prev=page > 1
    )


@router.get("/{command_id}", response_model=CommandResponse)
def get_command(
    command_id: UUID,
    db: Session = Depends(get_db)
):
    """Get command by ID."""
    command_service = CommandService(db)
    command = command_service.get_command(command_id)
    
    if not command:
        raise HTTPException(status_code=404, detail="Command not found")
    
    return command


@router.put("/{command_id}", response_model=CommandResponse)
def update_command(
    command_id: UUID,
    update_data: CommandUpdate,
    db: Session = Depends(get_db)
):
    """Update command."""
    command_service = CommandService(db)
    command = command_service.update_command(command_id, update_data)
    
    if not command:
        raise HTTPException(status_code=404, detail="Command not found")
    
    return command


@router.post("/{command_id}/send")
async def send_command(
    command_id: UUID,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db)
):
    """Send command to device immediately."""
    command_service = CommandService(db)
    command = command_service.get_command(command_id)
    
    if not command:
        raise HTTPException(status_code=404, detail="Command not found")
    
    if not command.is_ready_to_send:
        raise HTTPException(
            status_code=400, 
            detail=f"Command not ready to send. Status: {command.status.value}"
        )
    
    # Queue command for immediate sending
    background_tasks.add_task(send_command_task, str(command_id))
    
    return {"message": "Command queued for sending", "command_id": str(command_id)}


@router.post("/{command_id}/cancel")
def cancel_command(
    command_id: UUID,
    db: Session = Depends(get_db)
):
    """Cancel a pending command."""
    command_service = CommandService(db)
    command = command_service.get_command(command_id)
    
    if not command:
        raise HTTPException(status_code=404, detail="Command not found")
    
    from ..models.command import CommandStatus
    
    if command.status not in [CommandStatus.PENDING, CommandStatus.QUEUED]:
        raise HTTPException(
            status_code=400,
            detail=f"Cannot cancel command with status: {command.status.value}"
        )
    
    command.status = CommandStatus.CANCELLED
    command.error_message = "Cancelled by user"
    db.commit()
    
    return {"message": "Command cancelled successfully"}


@router.post("/{command_id}/retry")
async def retry_command(
    command_id: UUID,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db)
):
    """Retry a failed command."""
    command_service = CommandService(db)
    command = command_service.get_command(command_id)
    
    if not command:
        raise HTTPException(status_code=404, detail="Command not found")
    
    if not command.can_retry:
        raise HTTPException(
            status_code=400,
            detail="Command cannot be retried (max retries reached or not failed)"
        )
    
    # Increment retry and queue for sending
    command.increment_retry()
    db.commit()
    
    background_tasks.add_task(send_command_task, str(command_id))
    
    return {"message": "Command retry queued", "retry_count": command.retry_count}


@router.post("/{command_id}/response")
async def submit_command_response(
    command_id: UUID,
    response_data: Dict[str, Any],
    db: Session = Depends(get_db)
):
    """Submit response from device for a command."""
    command_service = CommandService(db)
    
    response_type = response_data.get("type", "result")
    message = response_data.get("message")
    data = response_data.get("data", {})
    
    success = await command_service.process_command_response(
        command_id, response_type, data, message
    )
    
    if not success:
        raise HTTPException(status_code=404, detail="Command not found")
    
    return {"message": "Response processed successfully"}


@router.get("/{command_id}/executions", response_model=List[CommandExecutionResponse])
def get_command_executions(
    command_id: UUID,
    db: Session = Depends(get_db)
):
    """Get execution history for a command."""
    command_service = CommandService(db)
    command = command_service.get_command(command_id)
    
    if not command:
        raise HTTPException(status_code=404, detail="Command not found")
    
    return command.executions


@router.get("/{command_id}/responses")
def get_command_responses(
    command_id: UUID,
    db: Session = Depends(get_db)
):
    """Get all responses for a command."""
    command_service = CommandService(db)
    command = command_service.get_command(command_id)
    
    if not command:
        raise HTTPException(status_code=404, detail="Command not found")
    
    return command.responses


@router.get("/stats/overview", response_model=CommandStats)
def get_command_stats(db: Session = Depends(get_db)):
    """Get command statistics."""
    command_service = CommandService(db)
    stats = command_service.get_command_stats()
    return CommandStats(**stats)


@router.get("/types/{command_type}/stats")
def get_command_type_stats(
    command_type: str,
    db: Session = Depends(get_db)
):
    """Get statistics for a specific command type."""
    command_service = CommandService(db)
    
    commands, total = command_service.list_commands(
        command_type=command_type,
        page=1,
        per_page=10000  # Get all for stats
    )
    
    from ..models.command import CommandStatus
    
    status_counts = {}
    for status in CommandStatus:
        count = len([c for c in commands if c.status == status])
        status_counts[status.value] = count
    
    completed = status_counts.get("completed", 0)
    failed = status_counts.get("failed", 0)
    total_finished = completed + failed
    success_rate = (completed / total_finished * 100) if total_finished > 0 else 0
    
    return {
        "command_type": command_type,
        "total_commands": total,
        "by_status": status_counts,
        "success_rate": success_rate
    }


@router.post("/cleanup/expired")
def cleanup_expired_commands(db: Session = Depends(get_db)):
    """Manually trigger cleanup of expired commands."""
    from ..tasks.command_tasks import cleanup_expired_commands
    
    # Run cleanup task synchronously for immediate response
    result = cleanup_expired_commands.delay()
    
    return {"message": "Expired command cleanup initiated", "task_id": result.id}


@router.post("/retry/failed")
async def retry_failed_commands(background_tasks: BackgroundTasks):
    """Manually trigger retry of failed commands."""
    from ..tasks.command_tasks import retry_failed_commands
    
    background_tasks.add_task(retry_failed_commands)
    
    return {"message": "Failed command retry initiated"}


@router.get("/correlation/{correlation_id}", response_model=List[CommandResponse])
def get_commands_by_correlation(
    correlation_id: str,
    db: Session = Depends(get_db)
):
    """Get all commands with the same correlation ID."""
    command_service = CommandService(db)
    
    commands, _ = command_service.list_commands(
        correlation_id=correlation_id,
        page=1,
        per_page=1000
    )
    
    return commands


@router.delete("/{command_id}")
def delete_command(
    command_id: UUID,
    db: Session = Depends(get_db)
):
    """Delete a command (admin only)."""
    command_service = CommandService(db)
    command = command_service.get_command(command_id)
    
    if not command:
        raise HTTPException(status_code=404, detail="Command not found")
    
    from ..models.command import CommandStatus
    
    # Only allow deletion of completed, failed, or cancelled commands
    if command.status in [CommandStatus.PENDING, CommandStatus.QUEUED, CommandStatus.SENT, CommandStatus.RUNNING]:
        raise HTTPException(
            status_code=400,
            detail="Cannot delete active command. Cancel first."
        )
    
    db.delete(command)
    db.commit()
    
    return {"message": "Command deleted successfully"}