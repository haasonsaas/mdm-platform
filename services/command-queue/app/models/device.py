from sqlalchemy import Column, String, DateTime, Boolean, Text, JSON
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import relationship
import uuid
from datetime import datetime

from ..core.database import Base


class Device(Base):
    """Device model for managing enrolled devices."""
    
    __tablename__ = "devices"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    device_id = Column(String(255), unique=True, nullable=False, index=True)
    device_name = Column(String(255), nullable=True)
    platform = Column(String(50), nullable=False)  # ios, android, windows, macos
    os_version = Column(String(50), nullable=True)
    model = Column(String(100), nullable=True)
    
    # APNs/FCM tokens
    push_token = Column(Text, nullable=True)
    push_magic = Column(String(255), nullable=True)  # For APNs
    
    # Device status
    is_enrolled = Column(Boolean, default=True)
    is_online = Column(Boolean, default=False)
    last_checkin = Column(DateTime, nullable=True)
    last_seen = Column(DateTime, nullable=True)
    
    # Device capabilities and metadata
    capabilities = Column(JSON, nullable=True)  # Supported commands, features
    metadata = Column(JSON, nullable=True)  # Additional device info
    
    # Timestamps
    enrolled_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    
    # Relationships
    commands = relationship("Command", back_populates="device", cascade="all, delete-orphan")
    executions = relationship("CommandExecution", back_populates="device", cascade="all, delete-orphan")
    
    def __repr__(self):
        return f"<Device(id={self.id}, device_id={self.device_id}, platform={self.platform})>"
    
    @property
    def is_active(self) -> bool:
        """Check if device is active (enrolled and recently seen)."""
        if not self.is_enrolled:
            return False
        
        if not self.last_seen:
            return False
        
        # Consider device active if seen within last 24 hours
        from datetime import timedelta
        return (datetime.utcnow() - self.last_seen) < timedelta(hours=24)
    
    def update_last_seen(self):
        """Update the last seen timestamp."""
        self.last_seen = datetime.utcnow()
        self.is_online = True
    
    def supports_command(self, command_type: str) -> bool:
        """Check if device supports a specific command type."""
        if not self.capabilities:
            return False
        
        supported_commands = self.capabilities.get("supported_commands", [])
        return command_type in supported_commands