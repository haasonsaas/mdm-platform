from sqlalchemy import Column, String, DateTime, Boolean, Text, JSON, Integer, ForeignKey, Enum
from sqlalchemy.dialects.postgresql import UUID
from sqlalchemy.orm import relationship
import uuid
from datetime import datetime
from enum import Enum as PyEnum

from ..core.database import Base


class CommandStatus(PyEnum):
    """Command execution status."""
    PENDING = "pending"
    QUEUED = "queued"
    SENT = "sent"
    ACKNOWLEDGED = "acknowledged"
    RUNNING = "running"
    COMPLETED = "completed"
    FAILED = "failed"
    TIMEOUT = "timeout"
    CANCELLED = "cancelled"


class CommandPriority(PyEnum):
    """Command priority levels."""
    LOW = "low"
    NORMAL = "normal"
    HIGH = "high"
    URGENT = "urgent"


class Command(Base):
    """Command model for device management commands."""
    
    __tablename__ = "commands"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    device_id = Column(UUID(as_uuid=True), ForeignKey("devices.id"), nullable=False, index=True)
    
    # Command details
    command_type = Column(String(100), nullable=False, index=True)
    command_data = Column(JSON, nullable=True)  # Command parameters
    
    # Metadata
    title = Column(String(255), nullable=True)
    description = Column(Text, nullable=True)
    
    # Status and priority
    status = Column(Enum(CommandStatus), default=CommandStatus.PENDING, index=True)
    priority = Column(Enum(CommandPriority), default=CommandPriority.NORMAL, index=True)
    
    # Scheduling
    scheduled_at = Column(DateTime, nullable=True)  # When to execute (null = immediate)
    expires_at = Column(DateTime, nullable=True)   # When command expires
    
    # Retry configuration
    max_retries = Column(Integer, default=3)
    retry_count = Column(Integer, default=0)
    retry_delay_seconds = Column(Integer, default=60)
    
    # Results
    result_data = Column(JSON, nullable=True)
    error_message = Column(Text, nullable=True)
    
    # Tracking
    created_by = Column(String(255), nullable=True)  # User/system that created command
    correlation_id = Column(String(255), nullable=True, index=True)  # For tracking related commands
    
    # Timestamps
    created_at = Column(DateTime, default=datetime.utcnow, index=True)
    updated_at = Column(DateTime, default=datetime.utcnow, onupdate=datetime.utcnow)
    sent_at = Column(DateTime, nullable=True)
    acknowledged_at = Column(DateTime, nullable=True)
    completed_at = Column(DateTime, nullable=True)
    
    # Relationships
    device = relationship("Device", back_populates="commands")
    executions = relationship("CommandExecution", back_populates="command", cascade="all, delete-orphan")
    responses = relationship("CommandResponse", back_populates="command", cascade="all, delete-orphan")
    
    def __repr__(self):
        return f"<Command(id={self.id}, type={self.command_type}, status={self.status})>"
    
    @property
    def is_expired(self) -> bool:
        """Check if command has expired."""
        if not self.expires_at:
            return False
        return datetime.utcnow() > self.expires_at
    
    @property
    def is_ready_to_send(self) -> bool:
        """Check if command is ready to be sent."""
        if self.status != CommandStatus.PENDING:
            return False
        
        if self.is_expired:
            return False
        
        if self.scheduled_at and self.scheduled_at > datetime.utcnow():
            return False
        
        return True
    
    @property
    def can_retry(self) -> bool:
        """Check if command can be retried."""
        return (
            self.status == CommandStatus.FAILED and
            self.retry_count < self.max_retries and
            not self.is_expired
        )
    
    def mark_as_sent(self):
        """Mark command as sent."""
        self.status = CommandStatus.SENT
        self.sent_at = datetime.utcnow()
    
    def mark_as_acknowledged(self):
        """Mark command as acknowledged by device."""
        self.status = CommandStatus.ACKNOWLEDGED
        self.acknowledged_at = datetime.utcnow()
    
    def mark_as_completed(self, result_data: dict = None):
        """Mark command as completed."""
        self.status = CommandStatus.COMPLETED
        self.completed_at = datetime.utcnow()
        if result_data:
            self.result_data = result_data
    
    def mark_as_failed(self, error_message: str = None):
        """Mark command as failed."""
        self.status = CommandStatus.FAILED
        if error_message:
            self.error_message = error_message
    
    def increment_retry(self):
        """Increment retry count and reset status."""
        self.retry_count += 1
        self.status = CommandStatus.PENDING
        self.error_message = None


class CommandExecution(Base):
    """Command execution tracking for detailed history."""
    
    __tablename__ = "command_executions"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    command_id = Column(UUID(as_uuid=True), ForeignKey("commands.id"), nullable=False, index=True)
    device_id = Column(UUID(as_uuid=True), ForeignKey("devices.id"), nullable=False, index=True)
    
    # Execution details
    execution_attempt = Column(Integer, nullable=False)  # Which retry attempt
    started_at = Column(DateTime, default=datetime.utcnow)
    completed_at = Column(DateTime, nullable=True)
    
    # Results
    status = Column(Enum(CommandStatus), nullable=False)
    result_data = Column(JSON, nullable=True)
    error_message = Column(Text, nullable=True)
    
    # Metadata
    execution_context = Column(JSON, nullable=True)  # Environment, agent version, etc.
    
    # Relationships
    command = relationship("Command", back_populates="executions")
    device = relationship("Device", back_populates="executions")
    
    def __repr__(self):
        return f"<CommandExecution(id={self.id}, attempt={self.execution_attempt}, status={self.status})>"


class CommandResponse(Base):
    """Device responses to commands."""
    
    __tablename__ = "command_responses"
    
    id = Column(UUID(as_uuid=True), primary_key=True, default=uuid.uuid4)
    command_id = Column(UUID(as_uuid=True), ForeignKey("commands.id"), nullable=False, index=True)
    
    # Response details
    response_type = Column(String(50), nullable=False)  # ack, progress, result, error
    response_data = Column(JSON, nullable=True)
    message = Column(Text, nullable=True)
    
    # Timestamps
    received_at = Column(DateTime, default=datetime.utcnow, index=True)
    
    # Relationships
    command = relationship("Command", back_populates="responses")
    
    def __repr__(self):
        return f"<CommandResponse(id={self.id}, type={self.response_type})>"