import asyncio
from typing import Optional, Dict, Any, List
import structlog
from aioapns import APNs, NotificationRequest, PushType
from aioapns.common import NotificationResult
import json

from ..core.config import settings
from ..models.device import Device
from ..models.command import Command

logger = structlog.get_logger()


class APNSService:
    """Apple Push Notification Service integration for command dispatch."""
    
    def __init__(self):
        self.apns_client: Optional[APNs] = None
        self._initialized = False
    
    async def initialize(self):
        """Initialize APNs client with configuration."""
        if self._initialized:
            return
        
        if not all([
            settings.APNS_KEY_ID,
            settings.APNS_TEAM_ID,
            settings.APNS_BUNDLE_ID,
            settings.APNS_PRIVATE_KEY_PATH
        ]):
            logger.warning("APNs configuration incomplete, push notifications disabled")
            return
        
        try:
            # Read private key file
            with open(settings.APNS_PRIVATE_KEY_PATH, 'r') as f:
                private_key = f.read()
            
            self.apns_client = APNs(
                key=private_key,
                key_id=settings.APNS_KEY_ID,
                team_id=settings.APNS_TEAM_ID,
                bundle_id=settings.APNS_BUNDLE_ID,
                use_sandbox=settings.APNS_USE_SANDBOX
            )
            
            self._initialized = True
            logger.info("APNs client initialized successfully")
            
        except Exception as e:
            logger.error("Failed to initialize APNs client", error=str(e))
            raise
    
    async def send_command(self, device: Device, command: Command) -> bool:
        """Send command to device via APNs push notification."""
        if not self._initialized:
            await self.initialize()
        
        if not self.apns_client:
            logger.error("APNs client not available")
            return False
        
        if not device.push_token:
            logger.error("Device has no push token", device_id=device.device_id)
            return False
        
        try:
            # Prepare notification payload
            payload = self._build_command_payload(command)
            
            # Create notification request
            request = NotificationRequest(
                device_token=device.push_token,
                message=payload,
                push_type=PushType.BACKGROUND,
                priority=10 if command.priority.value in ['high', 'urgent'] else 5,
                topic=settings.APNS_BUNDLE_ID,
                collapse_id=f"cmd_{command.command_type}",
                expiration=command.expires_at
            )
            
            # Add push magic for MDM commands
            if device.push_magic:
                request.headers = {"X-Push-Magic": device.push_magic}
            
            # Send notification
            result: NotificationResult = await self.apns_client.send_notification(request)
            
            if result.is_successful:
                logger.info(
                    "Command sent successfully via APNs",
                    device_id=device.device_id,
                    command_id=str(command.id),
                    command_type=command.command_type
                )
                return True
            else:
                logger.error(
                    "Failed to send command via APNs",
                    device_id=device.device_id,
                    command_id=str(command.id),
                    status=result.status,
                    description=result.description
                )
                return False
                
        except Exception as e:
            logger.error(
                "Exception sending APNs notification",
                device_id=device.device_id,
                command_id=str(command.id),
                error=str(e)
            )
            return False
    
    async def send_bulk_commands(
        self, 
        device_commands: List[tuple[Device, Command]]
    ) -> Dict[str, bool]:
        """Send multiple commands in batch."""
        if not self._initialized:
            await self.initialize()
        
        if not self.apns_client:
            logger.error("APNs client not available")
            return {}
        
        results = {}
        
        # Create notification requests
        requests = []
        request_map = {}
        
        for device, command in device_commands:
            if not device.push_token:
                results[str(command.id)] = False
                continue
            
            payload = self._build_command_payload(command)
            
            request = NotificationRequest(
                device_token=device.push_token,
                message=payload,
                push_type=PushType.BACKGROUND,
                priority=10 if command.priority.value in ['high', 'urgent'] else 5,
                topic=settings.APNS_BUNDLE_ID,
                collapse_id=f"cmd_{command.command_type}",
                expiration=command.expires_at
            )
            
            if device.push_magic:
                request.headers = {"X-Push-Magic": device.push_magic}
            
            requests.append(request)
            request_map[len(requests) - 1] = (device, command)
        
        # Send notifications in batch
        try:
            batch_results = await self.apns_client.send_notifications(requests)
            
            for i, result in enumerate(batch_results):
                device, command = request_map[i]
                command_id = str(command.id)
                
                if result.is_successful:
                    results[command_id] = True
                    logger.info(
                        "Bulk command sent successfully",
                        device_id=device.device_id,
                        command_id=command_id
                    )
                else:
                    results[command_id] = False
                    logger.error(
                        "Bulk command failed",
                        device_id=device.device_id,
                        command_id=command_id,
                        status=result.status
                    )
                    
        except Exception as e:
            logger.error("Exception in bulk APNs send", error=str(e))
            # Mark all remaining as failed
            for device, command in request_map.values():
                results[str(command.id)] = False
        
        return results
    
    def _build_command_payload(self, command: Command) -> Dict[str, Any]:
        """Build APNs payload for command."""
        payload = {
            "aps": {
                "content-available": 1,
                "alert": {
                    "title": command.title or f"Command: {command.command_type}",
                    "body": command.description or f"Execute {command.command_type} command"
                }
            },
            "command": {
                "id": str(command.id),
                "type": command.command_type,
                "data": command.command_data or {},
                "priority": command.priority.value,
                "correlation_id": command.correlation_id,
                "created_at": command.created_at.isoformat(),
                "expires_at": command.expires_at.isoformat() if command.expires_at else None
            }
        }
        
        # Add MDM-specific fields for device management commands
        if self._is_mdm_command(command.command_type):
            payload["mdm"] = {
                "command_uuid": str(command.id),
                "push_magic": True
            }
        
        return payload
    
    def _is_mdm_command(self, command_type: str) -> bool:
        """Check if command is an MDM command requiring special handling."""
        mdm_commands = {
            "device_lock", "device_wipe", "install_profile", 
            "remove_profile", "install_app", "remove_app",
            "device_information", "security_info", "restrictions"
        }
        return command_type in mdm_commands
    
    async def validate_device_token(self, device_token: str) -> bool:
        """Validate device token by sending a test notification."""
        if not self._initialized:
            await self.initialize()
        
        if not self.apns_client:
            return False
        
        try:
            # Send minimal test notification
            request = NotificationRequest(
                device_token=device_token,
                message={"aps": {"content-available": 1}},
                push_type=PushType.BACKGROUND,
                priority=5,
                topic=settings.APNS_BUNDLE_ID
            )
            
            result = await self.apns_client.send_notification(request)
            return result.is_successful
            
        except Exception as e:
            logger.error("Token validation failed", error=str(e))
            return False
    
    async def close(self):
        """Close APNs client connection."""
        if self.apns_client:
            await self.apns_client.close()
            self._initialized = False
            logger.info("APNs client closed")


# Global APNs service instance
apns_service = APNSService()