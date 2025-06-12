from typing import List, Optional, Dict, Any, Tuple
from uuid import UUID
from datetime import datetime, timedelta
from sqlalchemy.orm import Session
from sqlalchemy import and_, or_, desc, asc
import structlog

from ..models.command import Command, CommandExecution, CommandResponse, CommandStatus, CommandPriority
from ..models.device import Device
from ..schemas.command import CommandCreate, CommandUpdate, BulkCommandCreate
from ..core.redis import redis_client
from .apns_service import apns_service

logger = structlog.get_logger()


class CommandService:
    """Service for managing device commands."""
    
    def __init__(self, db: Session):
        self.db = db
    
    async def create_command(self, command_data: CommandCreate) -> Command:
        """Create a new command."""
        # Validate device exists and is enrolled
        device = self.db.query(Device).filter(
            Device.id == command_data.device_id,
            Device.is_enrolled == True
        ).first()
        
        if not device:
            raise ValueError("Device not found or not enrolled")
        
        # Check if device supports this command type
        if not device.supports_command(command_data.command_type):
            logger.warning(
                "Device may not support command type",
                device_id=str(device.id),
                command_type=command_data.command_type
            )
        
        # Create command
        command = Command(
            device_id=command_data.device_id,
            command_type=command_data.command_type,
            command_data=command_data.command_data,
            title=command_data.title,
            description=command_data.description,
            priority=command_data.priority or CommandPriority.NORMAL,
            scheduled_at=command_data.scheduled_at,
            expires_at=command_data.expires_at or self._default_expiry(),
            max_retries=command_data.max_retries or 3,
            retry_delay_seconds=command_data.retry_delay_seconds or 60,
            correlation_id=command_data.correlation_id,
            created_by=command_data.created_by
        )
        
        self.db.add(command)
        self.db.commit()
        self.db.refresh(command)
        
        # Cache command for quick access
        await self._cache_command(command)
        
        # Queue for immediate processing if not scheduled
        if not command.scheduled_at or command.scheduled_at <= datetime.utcnow():
            await self._queue_command(command)
        
        logger.info(
            "Command created",
            command_id=str(command.id),
            device_id=str(device.id),
            command_type=command.command_type
        )
        
        return command
    
    async def create_bulk_commands(self, bulk_data: BulkCommandCreate) -> Tuple[List[Command], List[Dict[str, str]]]:
        """Create commands for multiple devices."""
        created_commands = []
        failed_devices = []
        
        # Validate all devices exist and are enrolled
        devices = self.db.query(Device).filter(
            Device.id.in_(bulk_data.device_ids),
            Device.is_enrolled == True
        ).all()
        
        found_device_ids = {device.id for device in devices}
        missing_device_ids = set(bulk_data.device_ids) - found_device_ids
        
        # Track missing devices
        for device_id in missing_device_ids:
            failed_devices.append({
                "device_id": str(device_id),
                "error": "Device not found or not enrolled"
            })
        
        # Create commands for valid devices
        commands_to_queue = []
        
        for device in devices:
            try:
                # Check device capabilities
                if not device.supports_command(bulk_data.command_type):
                    logger.warning(
                        "Device may not support command type",
                        device_id=str(device.id),
                        command_type=bulk_data.command_type
                    )
                
                command = Command(
                    device_id=device.id,
                    command_type=bulk_data.command_type,
                    command_data=bulk_data.command_data,
                    title=bulk_data.title,
                    description=bulk_data.description,
                    priority=bulk_data.priority or CommandPriority.NORMAL,
                    scheduled_at=bulk_data.scheduled_at,
                    expires_at=bulk_data.expires_at or self._default_expiry(),
                    correlation_id=bulk_data.correlation_id,
                    created_by=bulk_data.created_by
                )
                
                self.db.add(command)
                created_commands.append(command)
                
                # Queue for processing if not scheduled
                if not command.scheduled_at or command.scheduled_at <= datetime.utcnow():
                    commands_to_queue.append(command)
                    
            except Exception as e:
                failed_devices.append({
                    "device_id": str(device.id),
                    "error": str(e)
                })
        
        # Commit all commands
        if created_commands:
            self.db.commit()
            
            # Refresh and cache commands
            for command in created_commands:
                self.db.refresh(command)
                await self._cache_command(command)
            
            # Queue commands for processing
            for command in commands_to_queue:
                await self._queue_command(command)
        
        logger.info(
            "Bulk commands created",
            created_count=len(created_commands),
            failed_count=len(failed_devices),
            command_type=bulk_data.command_type
        )
        
        return created_commands, failed_devices
    
    def get_command(self, command_id: UUID) -> Optional[Command]:
        """Get command by ID."""
        return self.db.query(Command).filter(Command.id == command_id).first()
    
    def update_command(self, command_id: UUID, update_data: CommandUpdate) -> Optional[Command]:
        """Update command."""
        command = self.get_command(command_id)
        if not command:
            return None
        
        # Update fields
        for field, value in update_data.dict(exclude_unset=True).items():
            setattr(command, field, value)
        
        self.db.commit()
        self.db.refresh(command)
        
        return command
    
    def list_commands(
        self,
        device_id: Optional[UUID] = None,
        status: Optional[CommandStatus] = None,
        command_type: Optional[str] = None,
        priority: Optional[CommandPriority] = None,
        created_after: Optional[datetime] = None,
        correlation_id: Optional[str] = None,
        page: int = 1,
        per_page: int = 50
    ) -> Tuple[List[Command], int]:
        """List commands with filtering."""
        query = self.db.query(Command)
        
        # Apply filters
        if device_id:
            query = query.filter(Command.device_id == device_id)
        if status:
            query = query.filter(Command.status == status)
        if command_type:
            query = query.filter(Command.command_type == command_type)
        if priority:
            query = query.filter(Command.priority == priority)
        if created_after:
            query = query.filter(Command.created_at >= created_after)
        if correlation_id:
            query = query.filter(Command.correlation_id == correlation_id)
        
        # Get total count
        total = query.count()
        
        # Apply pagination and ordering
        commands = query.order_by(desc(Command.created_at)).offset(
            (page - 1) * per_page
        ).limit(per_page).all()
        
        return commands, total
    
    async def send_command(self, command_id: UUID) -> bool:
        """Send command to device via APNs."""
        command = self.get_command(command_id)
        if not command:
            return False
        
        if not command.is_ready_to_send:
            logger.warning(
                "Command not ready to send",
                command_id=str(command_id),
                status=command.status.value
            )
            return False
        
        # Get device
        device = self.db.query(Device).filter(Device.id == command.device_id).first()
        if not device:
            logger.error("Device not found for command", command_id=str(command_id))
            return False
        
        # Create execution record
        execution = CommandExecution(
            command_id=command.id,
            device_id=device.id,
            execution_attempt=command.retry_count + 1,
            status=CommandStatus.SENT
        )
        self.db.add(execution)
        
        # Send via APNs
        success = await apns_service.send_command(device, command)
        
        if success:
            command.mark_as_sent()
            execution.status = CommandStatus.SENT
            
            # Set timeout for command
            await self._set_command_timeout(command)
        else:
            command.mark_as_failed("Failed to send via APNs")
            execution.status = CommandStatus.FAILED
            execution.error_message = "APNs send failed"
            execution.completed_at = datetime.utcnow()
        
        self.db.commit()
        
        # Update cache
        await self._cache_command(command)
        
        # Publish status update
        await self._publish_command_update(command)
        
        return success
    
    async def process_command_response(
        self,
        command_id: UUID,
        response_type: str,
        response_data: Dict[str, Any],
        message: Optional[str] = None
    ) -> bool:
        """Process response from device."""
        command = self.get_command(command_id)
        if not command:
            logger.error("Command not found for response", command_id=str(command_id))
            return False
        
        # Create response record
        response = CommandResponse(
            command_id=command.id,
            response_type=response_type,
            response_data=response_data,
            message=message
        )
        self.db.add(response)
        
        # Update command based on response type
        if response_type == "ack":
            command.mark_as_acknowledged()
        elif response_type == "progress":
            command.status = CommandStatus.RUNNING
        elif response_type == "result":
            command.mark_as_completed(response_data)
        elif response_type == "error":
            error_msg = message or response_data.get("error", "Unknown error")
            command.mark_as_failed(error_msg)
        
        # Update latest execution
        latest_execution = self.db.query(CommandExecution).filter(
            CommandExecution.command_id == command.id
        ).order_by(desc(CommandExecution.started_at)).first()
        
        if latest_execution:
            latest_execution.status = command.status
            if command.status in [CommandStatus.COMPLETED, CommandStatus.FAILED]:
                latest_execution.completed_at = datetime.utcnow()
                latest_execution.result_data = response_data
                if command.error_message:
                    latest_execution.error_message = command.error_message
        
        self.db.commit()
        
        # Update cache and notify
        await self._cache_command(command)
        await self._publish_command_update(command)
        
        logger.info(
            "Command response processed",
            command_id=str(command_id),
            response_type=response_type,
            status=command.status.value
        )
        
        return True
    
    async def retry_failed_commands(self) -> int:
        """Retry commands that can be retried."""
        # Find commands that can be retried
        retry_candidates = self.db.query(Command).filter(
            Command.status == CommandStatus.FAILED,
            Command.retry_count < Command.max_retries,
            or_(
                Command.expires_at.is_(None),
                Command.expires_at > datetime.utcnow()
            )
        ).all()
        
        retry_count = 0
        
        for command in retry_candidates:
            # Check if enough time has passed since last attempt
            last_execution = self.db.query(CommandExecution).filter(
                CommandExecution.command_id == command.id
            ).order_by(desc(CommandExecution.started_at)).first()
            
            if last_execution and last_execution.started_at:
                time_since_last = datetime.utcnow() - last_execution.started_at
                if time_since_last.total_seconds() < command.retry_delay_seconds:
                    continue
            
            # Increment retry and queue
            command.increment_retry()
            await self._queue_command(command)
            retry_count += 1
        
        if retry_count > 0:
            self.db.commit()
            logger.info("Retrying failed commands", retry_count=retry_count)
        
        return retry_count
    
    async def process_scheduled_commands(self) -> int:
        """Process commands scheduled for execution."""
        now = datetime.utcnow()
        
        scheduled_commands = self.db.query(Command).filter(
            Command.status == CommandStatus.PENDING,
            Command.scheduled_at <= now,
            or_(
                Command.expires_at.is_(None),
                Command.expires_at > now
            )
        ).all()
        
        for command in scheduled_commands:
            await self._queue_command(command)
        
        if scheduled_commands:
            logger.info("Processed scheduled commands", count=len(scheduled_commands))
        
        return len(scheduled_commands)
    
    def get_command_stats(self) -> Dict[str, Any]:
        """Get command statistics."""
        total = self.db.query(Command).count()
        
        stats = {
            "total_commands": total,
            "by_status": {},
            "by_type": {},
            "by_priority": {}
        }
        
        # Stats by status
        for status in CommandStatus:
            count = self.db.query(Command).filter(Command.status == status).count()
            stats["by_status"][status.value] = count
        
        # Stats by type (top 10)
        type_stats = self.db.query(
            Command.command_type,
            self.db.func.count(Command.id).label('count')
        ).group_by(Command.command_type).order_by(desc('count')).limit(10).all()
        
        stats["by_type"] = {cmd_type: count for cmd_type, count in type_stats}
        
        # Stats by priority
        for priority in CommandPriority:
            count = self.db.query(Command).filter(Command.priority == priority).count()
            stats["by_priority"][priority.value] = count
        
        # Success rate
        completed = stats["by_status"].get("completed", 0)
        failed = stats["by_status"].get("failed", 0)
        total_finished = completed + failed
        
        if total_finished > 0:
            stats["success_rate"] = (completed / total_finished) * 100
        else:
            stats["success_rate"] = 0.0
        
        return stats
    
    def _default_expiry(self) -> datetime:
        """Get default command expiry time."""
        return datetime.utcnow() + timedelta(hours=24)
    
    async def _cache_command(self, command: Command):
        """Cache command data in Redis."""
        cache_key = f"command:{command.id}"
        cache_data = {
            "id": str(command.id),
            "device_id": str(command.device_id),
            "command_type": command.command_type,
            "status": command.status.value,
            "priority": command.priority.value,
            "created_at": command.created_at.isoformat(),
            "expires_at": command.expires_at.isoformat() if command.expires_at else None
        }
        
        await redis_client.set(cache_key, cache_data, ex=3600)  # Cache for 1 hour
    
    async def _queue_command(self, command: Command):
        """Queue command for processing."""
        queue_key = f"command_queue:{command.priority.value}"
        await redis_client.publish("command_queue", {
            "action": "queue_command",
            "command_id": str(command.id),
            "priority": command.priority.value
        })
    
    async def _set_command_timeout(self, command: Command):
        """Set timeout for command execution."""
        timeout_key = f"command_timeout:{command.id}"
        timeout_seconds = 300  # 5 minutes default
        
        await redis_client.set(timeout_key, str(command.id), ex=timeout_seconds)
    
    async def _publish_command_update(self, command: Command):
        """Publish command status update."""
        await redis_client.publish("command_updates", {
            "command_id": str(command.id),
            "device_id": str(command.device_id),
            "status": command.status.value,
            "updated_at": command.updated_at.isoformat()
        })