from sqlalchemy import Column, String, DateTime, Boolean, Integer, JSON, ForeignKey
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import relationship
import uuid
from datetime import datetime

from ..core.database import Base


class CommandQueue(Base):
    """Queue management for command processing."""
    
    __tablename__ = "command_queues"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    name = Column(String(100), unique=True, nullable=False, index=True)
    description = Column(String(255), nullable=True)
    
    # Queue configuration
    is_active = Column(Boolean, default=True)
    max_concurrent_commands = Column(Integer, default=10)
    default_priority = Column(String(20), default="normal")
    
    # Processing settings
    batch_size = Column(Integer, default=50)
    processing_interval_seconds = Column(Integer, default=30)
    
    # Filtering rules (JSON)
    device_filters = Column(JSON, nullable=True)  # Platform, capabilities, etc.
    command_filters = Column(JSON, nullable=True)  # Types, priorities, etc.
    
    # Statistics
    total_commands_processed = Column(Integer, default=0)
    total_commands_failed = Column(Integer, default=0)
    last_processed_at = Column(DateTime, nullable=True)
    
    # Timestamps
    created_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    
    def __repr__(self):
        return f"<CommandQueue(id={self.id}, name={self.name}, active={self.is_active})>"
    
    @property
    def success_rate(self) -> float:
        """Calculate success rate for the queue."""
        if self.total_commands_processed == 0:
            return 0.0
        
        successful = self.total_commands_processed - self.total_commands_failed
        return (successful / self.total_commands_processed) * 100
    
    def increment_processed(self):
        """Increment processed command count."""
        self.total_commands_processed += 1
        self.last_processed_at = datetime.utcnow()
    
    def increment_failed(self):
        """Increment failed command count."""
        self.total_commands_failed += 1


class QueueMembership(Base):
    """Many-to-many relationship between devices and queues."""
    
    __tablename__ = "queue_memberships"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    device_id = Column(UUID(as_uuid=True), ForeignKey("devices.id"), nullable=False, index=True)
    queue_id = Column(UUID(as_uuid=True), ForeignKey("command_queues.id"), nullable=False, index=True)
    
    # Membership details
    is_active = Column(Boolean, default=True)
    priority = Column(Integer, default=0)  # Higher priority = processed first
    
    # Timestamps
    joined_at = Column(DateTime, default=datetime.utcnow)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    
    # Relationships
    device = relationship("Device")
    queue = relationship("CommandQueue")
    
    def __repr__(self):
        return f"<QueueMembership(device_id={self.device_id}, queue_id={self.queue_id})>"