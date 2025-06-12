from pydantic import BaseModel, Field
from typing import Optional, Dict, Any, List
from datetime import datetime
from uuid import UUID


class DeviceBase(BaseModel):
    """Base device schema."""
    device_id: str = Field(..., description="Unique device identifier")
    device_name: Optional[str] = Field(None, description="Human-readable device name")
    platform: str = Field(..., description="Device platform (ios, android, windows, macos)")
    os_version: Optional[str] = Field(None, description="Operating system version")
    model: Optional[str] = Field(None, description="Device model")
    push_token: Optional[str] = Field(None, description="Push notification token")
    push_magic: Optional[str] = Field(None, description="APNs push magic token")
    capabilities: Optional[Dict[str, Any]] = Field(None, description="Device capabilities")
    metadata: Optional[Dict[str, Any]] = Field(None, description="Additional device metadata")


class DeviceCreate(DeviceBase):
    """Schema for creating a new device."""
    pass


class DeviceUpdate(BaseModel):
    """Schema for updating a device."""
    device_name: Optional[str] = None
    os_version: Optional[str] = None
    model: Optional[str] = None
    push_token: Optional[str] = None
    push_magic: Optional[str] = None
    is_enrolled: Optional[bool] = None
    capabilities: Optional[Dict[str, Any]] = None
    metadata: Optional[Dict[str, Any]] = None


class DeviceResponse(DeviceBase):
    """Schema for device responses."""
    id: UUID
    is_enrolled: bool
    is_online: bool
    last_checkin: Optional[datetime]
    last_seen: Optional[datetime]
    enrolled_at: datetime
    updated_at: datetime
    
    class Config:
        from_attributes = True


class DeviceList(BaseModel):
    """Schema for paginated device list."""
    devices: List[DeviceResponse]
    total: int
    page: int
    per_page: int
    has_next: bool
    has_prev: bool


class DeviceStats(BaseModel):
    """Schema for device statistics."""
    total_devices: int
    online_devices: int
    enrolled_devices: int
    by_platform: Dict[str, int]
    recent_checkins: int