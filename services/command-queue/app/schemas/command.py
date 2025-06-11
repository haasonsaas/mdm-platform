from pydantic import BaseModel, Field
from typing import Optional, Dict, Any, List
from datetime import datetime
from uuid import UUID
from enum import Enum

from ..models.command import CommandStatus, CommandPriority


class CommandBase(BaseModel):
    """Base command schema."""
    command_type: str = Field(..., description="Type of command to execute")
    command_data: Optional[Dict[str, Any]] = Field(None, description="Command parameters")
    title: Optional[str] = Field(None, description="Human-readable command title")
    description: Optional[str] = Field(None, description="Command description")
    priority: Optional[CommandPriority] = Field(CommandPriority.NORMAL, description="Command priority")
    scheduled_at: Optional[datetime] = Field(None, description="When to execute command (null = immediate)")
    expires_at: Optional[datetime] = Field(None, description="When command expires")
    max_retries: Optional[int] = Field(3, description="Maximum retry attempts")
    retry_delay_seconds: Optional[int] = Field(60, description="Delay between retries in seconds")
    correlation_id: Optional[str] = Field(None, description="Correlation ID for tracking")


class CommandCreate(CommandBase):
    """Schema for creating a new command."""
    device_id: UUID = Field(..., description="Target device ID")
    created_by: Optional[str] = Field(None, description="User/system creating the command")


class CommandUpdate(BaseModel):
    """Schema for updating a command."""
    title: Optional[str] = None
    description: Optional[str] = None
    priority: Optional[CommandPriority] = None
    scheduled_at: Optional[datetime] = None
    expires_at: Optional[datetime] = None
    max_retries: Optional[int] = None
    status: Optional[CommandStatus] = None


class CommandResponse(CommandBase):
    """Schema for command responses."""
    id: UUID
    device_id: UUID
    status: CommandStatus
    retry_count: int
    result_data: Optional[Dict[str, Any]]
    error_message: Optional[str]
    created_at: datetime
    updated_at: datetime
    sent_at: Optional[datetime]
    acknowledged_at: Optional[datetime]
    completed_at: Optional[datetime]
    
    class Config:
        from_attributes = True


class CommandList(BaseModel):
    """Schema for paginated command list."""
    commands: List[CommandResponse]
    total: int
    page: int
    per_page: int
    has_next: bool
    has_prev: bool


class CommandExecutionResponse(BaseModel):
    """Schema for command execution responses."""
    id: UUID
    command_id: UUID
    device_id: UUID
    execution_attempt: int
    started_at: datetime
    completed_at: Optional[datetime]
    status: CommandStatus
    result_data: Optional[Dict[str, Any]]
    error_message: Optional[str]
    execution_context: Optional[Dict[str, Any]]
    
    class Config:
        from_attributes = True


class CommandResponseResponse(BaseModel):
    """Schema for device response to command."""
    id: UUID
    command_id: UUID
    response_type: str
    response_data: Optional[Dict[str, Any]]
    message: Optional[str]
    received_at: datetime
    
    class Config:
        from_attributes = True


class CommandStats(BaseModel):
    """Schema for command statistics."""
    total_commands: int
    pending_commands: int
    running_commands: int
    completed_commands: int
    failed_commands: int
    by_status: Dict[str, int]
    by_type: Dict[str, int]
    success_rate: float


class BulkCommandCreate(BaseModel):
    """Schema for creating commands in bulk."""
    device_ids: List[UUID] = Field(..., description="List of target device IDs")
    command_type: str = Field(..., description="Type of command to execute")
    command_data: Optional[Dict[str, Any]] = Field(None, description="Command parameters")
    title: Optional[str] = Field(None, description="Human-readable command title")
    description: Optional[str] = Field(None, description="Command description")
    priority: Optional[CommandPriority] = Field(CommandPriority.NORMAL, description="Command priority")
    scheduled_at: Optional[datetime] = Field(None, description="When to execute command")
    expires_at: Optional[datetime] = Field(None, description="When command expires")
    correlation_id: Optional[str] = Field(None, description="Correlation ID for tracking")
    created_by: Optional[str] = Field(None, description="User/system creating the commands")


class BulkCommandResponse(BaseModel):
    """Schema for bulk command creation response."""
    created_commands: List[UUID]
    failed_devices: List[Dict[str, str]]
    total_created: int
    total_failed: int