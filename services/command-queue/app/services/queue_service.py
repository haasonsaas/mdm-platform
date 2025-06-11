from typing import List, Optional, Dict, Any, Tuple
from uuid import UUID
from datetime import datetime
from sqlalchemy.orm import Session
from sqlalchemy import and_, or_, desc, func
import structlog

from ..models.queue import CommandQueue, QueueMembership
from ..models.device import Device
from ..models.command import Command, CommandStatus
from ..schemas.queue import QueueCreate, QueueUpdate, QueueMembershipCreate
from ..core.redis import redis_client

logger = structlog.get_logger()


class QueueService:
    """Service for managing command queues."""
    
    def __init__(self, db: Session):
        self.db = db
    
    def create_queue(self, queue_data: QueueCreate) -> CommandQueue:
        """Create a new command queue."""
        # Check if queue name already exists
        existing_queue = self.db.query(CommandQueue).filter(
            CommandQueue.name == queue_data.name
        ).first()
        
        if existing_queue:
            raise ValueError(f"Queue with name '{queue_data.name}' already exists")
        
        queue = CommandQueue(
            name=queue_data.name,
            description=queue_data.description,
            max_concurrent_commands=queue_data.max_concurrent_commands,
            default_priority=queue_data.default_priority,
            batch_size=queue_data.batch_size,
            processing_interval_seconds=queue_data.processing_interval_seconds,
            device_filters=queue_data.device_filters,
            command_filters=queue_data.command_filters
        )
        
        self.db.add(queue)
        self.db.commit()
        self.db.refresh(queue)
        
        logger.info("Command queue created", queue_name=queue.name, queue_id=str(queue.id))
        
        return queue
    
    def get_queue(self, queue_id: UUID) -> Optional[CommandQueue]:
        """Get queue by ID."""
        return self.db.query(CommandQueue).filter(CommandQueue.id == queue_id).first()
    
    def get_queue_by_name(self, name: str) -> Optional[CommandQueue]:
        """Get queue by name."""
        return self.db.query(CommandQueue).filter(CommandQueue.name == name).first()
    
    def update_queue(self, queue_id: UUID, update_data: QueueUpdate) -> Optional[CommandQueue]:
        """Update queue."""
        queue = self.get_queue(queue_id)
        if not queue:
            return None
        
        # Update fields
        for field, value in update_data.dict(exclude_unset=True).items():
            setattr(queue, field, value)
        
        self.db.commit()
        self.db.refresh(queue)
        
        logger.info("Queue updated", queue_id=str(queue_id), queue_name=queue.name)
        
        return queue
    
    def delete_queue(self, queue_id: UUID) -> bool:
        """Delete queue and its memberships."""
        queue = self.get_queue(queue_id)
        if not queue:
            return False
        
        # Delete queue memberships first
        self.db.query(QueueMembership).filter(
            QueueMembership.queue_id == queue_id
        ).delete()
        
        # Delete queue
        self.db.delete(queue)
        self.db.commit()
        
        logger.info("Queue deleted", queue_id=str(queue_id), queue_name=queue.name)
        
        return True
    
    def list_queues(
        self,
        is_active: Optional[bool] = None,
        page: int = 1,
        per_page: int = 50
    ) -> Tuple[List[CommandQueue], int]:
        """List queues with filtering."""
        query = self.db.query(CommandQueue)
        
        if is_active is not None:
            query = query.filter(CommandQueue.is_active == is_active)
        
        # Get total count
        total = query.count()
        
        # Apply pagination and ordering
        queues = query.order_by(CommandQueue.name).offset(
            (page - 1) * per_page
        ).limit(per_page).all()
        
        return queues, total
    
    def add_device_to_queue(
        self,
        queue_id: UUID,
        membership_data: QueueMembershipCreate
    ) -> Optional[QueueMembership]:
        """Add device to queue."""
        # Validate queue exists
        queue = self.get_queue(queue_id)
        if not queue:
            raise ValueError("Queue not found")
        
        # Validate device exists
        device = self.db.query(Device).filter(
            Device.id == membership_data.device_id
        ).first()
        if not device:
            raise ValueError("Device not found")
        
        # Check if membership already exists
        existing_membership = self.db.query(QueueMembership).filter(
            QueueMembership.queue_id == queue_id,
            QueueMembership.device_id == membership_data.device_id
        ).first()
        
        if existing_membership:
            # Update existing membership
            existing_membership.is_active = True
            existing_membership.priority = membership_data.priority
            self.db.commit()
            self.db.refresh(existing_membership)
            return existing_membership
        
        # Create new membership
        membership = QueueMembership(
            queue_id=queue_id,
            device_id=membership_data.device_id,
            priority=membership_data.priority
        )
        
        self.db.add(membership)
        self.db.commit()
        self.db.refresh(membership)
        
        logger.info(
            "Device added to queue",
            queue_id=str(queue_id),
            device_id=str(membership_data.device_id)
        )
        
        return membership
    
    def remove_device_from_queue(self, queue_id: UUID, device_id: UUID) -> bool:
        """Remove device from queue."""
        membership = self.db.query(QueueMembership).filter(
            QueueMembership.queue_id == queue_id,
            QueueMembership.device_id == device_id
        ).first()
        
        if not membership:
            return False
        
        self.db.delete(membership)
        self.db.commit()
        
        logger.info(
            "Device removed from queue",
            queue_id=str(queue_id),
            device_id=str(device_id)
        )
        
        return True
    
    def get_queue_devices(
        self,
        queue_id: UUID,
        is_active: Optional[bool] = None,
        page: int = 1,
        per_page: int = 50
    ) -> Tuple[List[Device], int]:
        """Get devices in a queue."""
        query = self.db.query(Device).join(QueueMembership).filter(
            QueueMembership.queue_id == queue_id
        )
        
        if is_active is not None:
            query = query.filter(QueueMembership.is_active == is_active)
        
        # Get total count
        total = query.count()
        
        # Apply pagination and ordering
        devices = query.order_by(
            desc(QueueMembership.priority),
            QueueMembership.joined_at
        ).offset((page - 1) * per_page).limit(per_page).all()
        
        return devices, total
    
    def get_device_queues(self, device_id: UUID) -> List[CommandQueue]:
        """Get queues that a device belongs to."""
        return self.db.query(CommandQueue).join(QueueMembership).filter(
            QueueMembership.device_id == device_id,
            QueueMembership.is_active == True,
            CommandQueue.is_active == True
        ).all()
    
    async def get_next_commands_for_queue(
        self,
        queue_id: UUID,
        limit: Optional[int] = None
    ) -> List[Command]:
        """Get next commands to process for a queue."""
        queue = self.get_queue(queue_id)
        if not queue or not queue.is_active:
            return []
        
        batch_size = limit or queue.batch_size
        
        # Get devices in this queue
        device_ids = self.db.query(QueueMembership.device_id).filter(
            QueueMembership.queue_id == queue_id,
            QueueMembership.is_active == True
        ).subquery()
        
        # Build base query for pending commands
        query = self.db.query(Command).filter(
            Command.device_id.in_(device_ids),
            Command.status == CommandStatus.PENDING,
            or_(
                Command.scheduled_at.is_(None),
                Command.scheduled_at <= datetime.utcnow()
            ),
            or_(
                Command.expires_at.is_(None),
                Command.expires_at > datetime.utcnow()
            )
        )
        
        # Apply command filters if configured
        if queue.command_filters:
            query = self._apply_command_filters(query, queue.command_filters)
        
        # Apply device filters if configured
        if queue.device_filters:
            query = self._apply_device_filters(query, queue.device_filters)
        
        # Order by priority and creation time
        commands = query.order_by(
            Command.priority.desc(),
            Command.created_at.asc()
        ).limit(batch_size).all()
        
        return commands
    
    def _apply_command_filters(self, query, filters: Dict[str, Any]):
        """Apply command filters to query."""
        if "command_types" in filters:
            query = query.filter(Command.command_type.in_(filters["command_types"]))
        
        if "priorities" in filters:
            query = query.filter(Command.priority.in_(filters["priorities"]))
        
        if "exclude_types" in filters:
            query = query.filter(~Command.command_type.in_(filters["exclude_types"]))
        
        return query
    
    def _apply_device_filters(self, query, filters: Dict[str, Any]):
        """Apply device filters to query."""
        # Join with device table for filtering
        query = query.join(Device)
        
        if "platforms" in filters:
            query = query.filter(Device.platform.in_(filters["platforms"]))
        
        if "enrolled_only" in filters and filters["enrolled_only"]:
            query = query.filter(Device.is_enrolled == True)
        
        if "online_only" in filters and filters["online_only"]:
            query = query.filter(Device.is_online == True)
        
        if "capabilities" in filters:
            # Filter by required capabilities
            for capability in filters["capabilities"]:
                query = query.filter(
                    Device.capabilities.contains({capability: True})
                )
        
        return query
    
    async def process_queue(self, queue_id: UUID) -> Dict[str, Any]:
        """Process commands in a queue."""
        queue = self.get_queue(queue_id)
        if not queue or not queue.is_active:
            return {"processed": 0, "errors": 0, "message": "Queue not active"}
        
        # Get commands to process
        commands = await self.get_next_commands_for_queue(queue_id)
        
        if not commands:
            return {"processed": 0, "errors": 0, "message": "No commands to process"}
        
        # Import here to avoid circular imports
        from .command_service import CommandService
        
        processed = 0
        errors = 0
        
        for command in commands:
            try:
                command_service = CommandService(self.db)
                success = await command_service.send_command(command.id)
                
                if success:
                    processed += 1
                    queue.increment_processed()
                else:
                    errors += 1
                    queue.increment_failed()
                    
            except Exception as e:
                logger.error(
                    "Error processing command in queue",
                    queue_id=str(queue_id),
                    command_id=str(command.id),
                    error=str(e)
                )
                errors += 1
                queue.increment_failed()
        
        # Update queue statistics
        if processed > 0 or errors > 0:
            self.db.commit()
        
        logger.info(
            "Queue processing completed",
            queue_id=str(queue_id),
            processed=processed,
            errors=errors
        )
        
        return {
            "processed": processed,
            "errors": errors,
            "message": f"Processed {processed} commands, {errors} errors"
        }
    
    def get_queue_stats(self) -> Dict[str, Any]:
        """Get queue statistics."""
        total_queues = self.db.query(CommandQueue).count()
        active_queues = self.db.query(CommandQueue).filter(
            CommandQueue.is_active == True
        ).count()
        
        # Total devices in queues
        total_devices_in_queues = self.db.query(QueueMembership).filter(
            QueueMembership.is_active == True
        ).count()
        
        # Commands processed today
        today = datetime.utcnow().date()
        commands_today = self.db.query(func.sum(CommandQueue.total_commands_processed)).filter(
            func.date(CommandQueue.last_processed_at) == today
        ).scalar() or 0
        
        # Average success rate
        success_rates = self.db.query(CommandQueue.success_rate).filter(
            CommandQueue.total_commands_processed > 0
        ).all()
        
        avg_success_rate = 0.0
        if success_rates:
            avg_success_rate = sum(rate[0] for rate in success_rates) / len(success_rates)
        
        return {
            "total_queues": total_queues,
            "active_queues": active_queues,
            "total_devices_in_queues": total_devices_in_queues,
            "commands_processed_today": commands_today,
            "average_success_rate": avg_success_rate
        }
    
    def get_queue_performance_metrics(self, queue_id: UUID) -> Dict[str, Any]:
        """Get detailed performance metrics for a queue."""
        queue = self.get_queue(queue_id)
        if not queue:
            return {}
        
        # Recent commands (last 24 hours)
        recent_threshold = datetime.utcnow() - datetime.timedelta(hours=24)
        
        recent_commands = self.db.query(Command).join(QueueMembership).filter(
            QueueMembership.queue_id == queue_id,
            Command.created_at >= recent_threshold
        ).count()
        
        recent_completed = self.db.query(Command).join(QueueMembership).filter(
            QueueMembership.queue_id == queue_id,
            Command.status == CommandStatus.COMPLETED,
            Command.completed_at >= recent_threshold
        ).count()
        
        recent_failed = self.db.query(Command).join(QueueMembership).filter(
            QueueMembership.queue_id == queue_id,
            Command.status == CommandStatus.FAILED,
            Command.updated_at >= recent_threshold
        ).count()
        
        # Average processing time
        avg_processing_time = self.db.query(
            func.avg(
                func.extract('epoch', Command.completed_at - Command.created_at)
            )
        ).join(QueueMembership).filter(
            QueueMembership.queue_id == queue_id,
            Command.status == CommandStatus.COMPLETED,
            Command.completed_at.isnot(None)
        ).scalar()
        
        return {
            "queue_id": str(queue_id),
            "queue_name": queue.name,
            "recent_24h": {
                "total_commands": recent_commands,
                "completed": recent_completed,
                "failed": recent_failed,
                "success_rate": (recent_completed / recent_commands * 100) if recent_commands > 0 else 0
            },
            "average_processing_time_seconds": float(avg_processing_time) if avg_processing_time else 0,
            "total_processed": queue.total_commands_processed,
            "total_failed": queue.total_commands_failed,
            "overall_success_rate": queue.success_rate
        }