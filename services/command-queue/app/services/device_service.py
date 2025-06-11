from typing import List, Optional, Dict, Any, Tuple
from uuid import UUID
from datetime import datetime, timedelta
from sqlalchemy.orm import Session
from sqlalchemy import and_, or_, desc, func
import structlog

from ..models.device import Device
from ..models.command import Command, CommandStatus
from ..schemas.device import DeviceCreate, DeviceUpdate
from ..core.redis import redis_client
from .apns_service import apns_service

logger = structlog.get_logger()


class DeviceService:
    """Service for managing devices."""
    
    def __init__(self, db: Session):
        self.db = db
    
    async def register_device(self, device_data: DeviceCreate) -> Device:
        """Register a new device or update existing one."""
        # Check if device already exists
        existing_device = self.db.query(Device).filter(
            Device.device_id == device_data.device_id
        ).first()
        
        if existing_device:
            # Update existing device
            for field, value in device_data.dict(exclude_unset=True).items():
                if field != "device_id":  # Don't update device_id
                    setattr(existing_device, field, value)
            
            existing_device.update_last_seen()
            existing_device.is_enrolled = True
            
            self.db.commit()
            self.db.refresh(existing_device)
            
            await self._cache_device(existing_device)
            await self._publish_device_update(existing_device, "updated")
            
            logger.info(
                "Device updated",
                device_id=device_data.device_id,
                platform=device_data.platform
            )
            
            return existing_device
        
        # Create new device
        device = Device(
            device_id=device_data.device_id,
            device_name=device_data.device_name,
            platform=device_data.platform,
            os_version=device_data.os_version,
            model=device_data.model,
            push_token=device_data.push_token,
            push_magic=device_data.push_magic,
            capabilities=device_data.capabilities,
            metadata=device_data.metadata,
            is_enrolled=True
        )
        
        device.update_last_seen()
        
        self.db.add(device)
        self.db.commit()
        self.db.refresh(device)
        
        await self._cache_device(device)
        await self._publish_device_update(device, "registered")
        
        logger.info(
            "Device registered",
            device_id=device_data.device_id,
            platform=device_data.platform
        )
        
        return device
    
    def get_device(self, device_id: UUID) -> Optional[Device]:
        """Get device by ID."""
        return self.db.query(Device).filter(Device.id == device_id).first()
    
    def get_device_by_device_id(self, device_id: str) -> Optional[Device]:
        """Get device by device_id string."""
        return self.db.query(Device).filter(Device.device_id == device_id).first()
    
    def update_device(self, device_id: UUID, update_data: DeviceUpdate) -> Optional[Device]:
        """Update device."""
        device = self.get_device(device_id)
        if not device:
            return None
        
        # Update fields
        for field, value in update_data.dict(exclude_unset=True).items():
            setattr(device, field, value)
        
        self.db.commit()
        self.db.refresh(device)
        
        return device
    
    async def checkin_device(self, device_id: str, checkin_data: Dict[str, Any] = None) -> Optional[Device]:
        """Handle device check-in."""
        device = self.get_device_by_device_id(device_id)
        if not device:
            logger.warning("Unknown device attempted check-in", device_id=device_id)
            return None
        
        # Update device status
        device.update_last_seen()
        device.last_checkin = datetime.utcnow()
        
        # Update device info if provided
        if checkin_data:
            if "os_version" in checkin_data:
                device.os_version = checkin_data["os_version"]
            if "capabilities" in checkin_data:
                device.capabilities = checkin_data["capabilities"]
            if "metadata" in checkin_data:
                # Merge metadata
                if device.metadata:
                    device.metadata.update(checkin_data["metadata"])
                else:
                    device.metadata = checkin_data["metadata"]
        
        self.db.commit()
        self.db.refresh(device)
        
        await self._cache_device(device)
        await self._publish_device_update(device, "checkin")
        
        logger.info(
            "Device checked in",
            device_id=device_id,
            last_seen=device.last_seen.isoformat()
        )
        
        return device
    
    async def unenroll_device(self, device_id: UUID) -> bool:
        """Unenroll device."""
        device = self.get_device(device_id)
        if not device:
            return False
        
        device.is_enrolled = False
        device.is_online = False
        device.push_token = None
        device.push_magic = None
        
        # Cancel pending commands for this device
        pending_commands = self.db.query(Command).filter(
            Command.device_id == device_id,
            Command.status.in_([CommandStatus.PENDING, CommandStatus.QUEUED, CommandStatus.SENT])
        ).all()
        
        for command in pending_commands:
            command.status = CommandStatus.CANCELLED
        
        self.db.commit()
        
        await self._cache_device(device)
        await self._publish_device_update(device, "unenrolled")
        
        logger.info("Device unenrolled", device_id=str(device_id))
        
        return True
    
    def list_devices(
        self,
        platform: Optional[str] = None,
        is_enrolled: Optional[bool] = None,
        is_online: Optional[bool] = None,
        last_seen_after: Optional[datetime] = None,
        search: Optional[str] = None,
        page: int = 1,
        per_page: int = 50
    ) -> Tuple[List[Device], int]:
        """List devices with filtering."""
        query = self.db.query(Device)
        
        # Apply filters
        if platform:
            query = query.filter(Device.platform == platform)
        if is_enrolled is not None:
            query = query.filter(Device.is_enrolled == is_enrolled)
        if is_online is not None:
            query = query.filter(Device.is_online == is_online)
        if last_seen_after:
            query = query.filter(Device.last_seen >= last_seen_after)
        if search:
            search_filter = or_(
                Device.device_id.ilike(f"%{search}%"),
                Device.device_name.ilike(f"%{search}%"),
                Device.model.ilike(f"%{search}%")
            )
            query = query.filter(search_filter)
        
        # Get total count
        total = query.count()
        
        # Apply pagination and ordering
        devices = query.order_by(desc(Device.last_seen)).offset(
            (page - 1) * per_page
        ).limit(per_page).all()
        
        return devices, total
    
    async def update_push_token(self, device_id: str, push_token: str, push_magic: str = None) -> bool:
        """Update device push token."""
        device = self.get_device_by_device_id(device_id)
        if not device:
            return False
        
        # Validate token with APNs if possible
        if push_token:
            token_valid = await apns_service.validate_device_token(push_token)
            if not token_valid:
                logger.warning(
                    "Invalid push token provided",
                    device_id=device_id,
                    token_prefix=push_token[:8] if push_token else None
                )
                return False
        
        device.push_token = push_token
        if push_magic:
            device.push_magic = push_magic
        
        device.update_last_seen()
        
        self.db.commit()
        
        await self._cache_device(device)
        await self._publish_device_update(device, "token_updated")
        
        logger.info("Device push token updated", device_id=device_id)
        
        return True
    
    def get_device_commands(
        self,
        device_id: UUID,
        status: Optional[CommandStatus] = None,
        limit: int = 50
    ) -> List[Command]:
        """Get commands for a specific device."""
        query = self.db.query(Command).filter(Command.device_id == device_id)
        
        if status:
            query = query.filter(Command.status == status)
        
        return query.order_by(desc(Command.created_at)).limit(limit).all()
    
    async def cleanup_offline_devices(self, offline_threshold_hours: int = 48) -> int:
        """Mark devices as offline if not seen recently."""
        threshold = datetime.utcnow() - timedelta(hours=offline_threshold_hours)
        
        offline_devices = self.db.query(Device).filter(
            Device.is_online == True,
            or_(
                Device.last_seen < threshold,
                Device.last_seen.is_(None)
            )
        ).all()
        
        count = 0
        for device in offline_devices:
            device.is_online = False
            count += 1
        
        if count > 0:
            self.db.commit()
            logger.info("Marked devices as offline", count=count)
        
        return count
    
    def get_device_stats(self) -> Dict[str, Any]:
        """Get device statistics."""
        total = self.db.query(Device).count()
        enrolled = self.db.query(Device).filter(Device.is_enrolled == True).count()
        online = self.db.query(Device).filter(Device.is_online == True).count()
        
        # Stats by platform
        platform_stats = self.db.query(
            Device.platform,
            func.count(Device.id).label('count')
        ).group_by(Device.platform).all()
        
        # Recent check-ins (last 24 hours)
        recent_threshold = datetime.utcnow() - timedelta(hours=24)
        recent_checkins = self.db.query(Device).filter(
            Device.last_checkin >= recent_threshold
        ).count()
        
        return {
            "total_devices": total,
            "enrolled_devices": enrolled,
            "online_devices": online,
            "by_platform": {platform: count for platform, count in platform_stats},
            "recent_checkins": recent_checkins,
            "enrollment_rate": (enrolled / total * 100) if total > 0 else 0,
            "online_rate": (online / enrolled * 100) if enrolled > 0 else 0
        }
    
    async def bulk_update_devices(
        self,
        device_ids: List[UUID],
        update_data: DeviceUpdate
    ) -> Tuple[int, List[str]]:
        """Update multiple devices in bulk."""
        devices = self.db.query(Device).filter(Device.id.in_(device_ids)).all()
        
        updated_count = 0
        errors = []
        
        for device in devices:
            try:
                for field, value in update_data.dict(exclude_unset=True).items():
                    setattr(device, field, value)
                
                updated_count += 1
                await self._cache_device(device)
                
            except Exception as e:
                errors.append(f"Device {device.id}: {str(e)}")
        
        if updated_count > 0:
            self.db.commit()
            logger.info("Bulk device update completed", updated_count=updated_count)
        
        return updated_count, errors
    
    async def _cache_device(self, device: Device):
        """Cache device data in Redis."""
        cache_key = f"device:{device.device_id}"
        cache_data = {
            "id": str(device.id),
            "device_id": device.device_id,
            "platform": device.platform,
            "is_enrolled": device.is_enrolled,
            "is_online": device.is_online,
            "last_seen": device.last_seen.isoformat() if device.last_seen else None,
            "capabilities": device.capabilities
        }
        
        await redis_client.set(cache_key, cache_data, ex=1800)  # Cache for 30 minutes
    
    async def _publish_device_update(self, device: Device, action: str):
        """Publish device status update."""
        await redis_client.publish("device_updates", {
            "action": action,
            "device_id": device.device_id,
            "device_uuid": str(device.id),
            "platform": device.platform,
            "is_enrolled": device.is_enrolled,
            "is_online": device.is_online,
            "updated_at": device.updated_at.isoformat()
        })