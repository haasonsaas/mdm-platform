from pydantic import BaseModel, Field
from typing import Optional, Dict, Any, List
from datetime import datetime
from uuid import UUID


class QueueBase(BaseModel):
    """Base queue schema."""
    name: str = Field(..., description="Queue name")
    description: Optional[str] = Field(None, description="Queue description")
    max_concurrent_commands: Optional[int] = Field(10, description="Maximum concurrent commands")
    default_priority: Optional[str] = Field("normal", description="Default command priority")
    batch_size: Optional[int] = Field(50, description="Processing batch size")
    processing_interval_seconds: Optional[int] = Field(30, description="Processing interval")
    device_filters: Optional[Dict[str, Any]] = Field(None, description="Device filtering rules")
    command_filters: Optional[Dict[str, Any]] = Field(None, description="Command filtering rules")


class QueueCreate(QueueBase):
    """Schema for creating a new queue."""
    pass


class QueueUpdate(BaseModel):
    """Schema for updating a queue."""
    description: Optional[str] = None
    is_active: Optional[bool] = None
    max_concurrent_commands: Optional[int] = None
    default_priority: Optional[str] = None
    batch_size: Optional[int] = None
    processing_interval_seconds: Optional[int] = None
    device_filters: Optional[Dict[str, Any]] = None
    command_filters: Optional[Dict[str, Any]] = None


class QueueResponse(QueueBase):
    """Schema for queue responses."""
    id: UUID
    is_active: bool
    total_commands_processed: int
    total_commands_failed: int
    last_processed_at: Optional[datetime]
    created_at: datetime
    updated_at: datetime
    success_rate: float
    
    class Config:
        from_attributes = True


class QueueList(BaseModel):
    """Schema for paginated queue list."""
    queues: List[QueueResponse]
    total: int
    page: int
    per_page: int
    has_next: bool
    has_prev: bool


class QueueMembershipCreate(BaseModel):
    """Schema for adding device to queue."""
    device_id: UUID = Field(..., description="Device ID to add to queue")
    priority: Optional[int] = Field(0, description="Device priority in queue")


class QueueMembershipResponse(BaseModel):
    """Schema for queue membership response."""
    id: UUID
    device_id: UUID
    queue_id: UUID
    is_active: bool
    priority: int
    joined_at: datetime
    updated_at: datetime
    
    class Config:
        from_attributes = True


class QueueStats(BaseModel):
    """Schema for queue statistics."""
    total_queues: int
    active_queues: int
    total_devices_in_queues: int
    commands_processed_today: int
    average_success_rate: float