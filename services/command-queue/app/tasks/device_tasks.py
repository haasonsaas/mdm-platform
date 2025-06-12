from typing import List, Dict, Any
from datetime import datetime, timedelta
import asyncio
import structlog

from .celery_app import celery_app
from ..core.database import SessionLocal
from ..models.device import Device
from ..services.device_service import DeviceService
from ..services.apns_service import apns_service

logger = structlog.get_logger()


@celery_app.task
def cleanup_offline_devices(offline_threshold_hours: int = 48):
    """Mark devices as offline if not seen recently."""
    db = SessionLocal()
    try:
        device_service = DeviceService(db)
        offline_count = await device_service.cleanup_offline_devices(offline_threshold_hours)
        
        logger.info(
            "Offline device cleanup completed", 
            offline_count=offline_count,
            threshold_hours=offline_threshold_hours
        )
        
        return {"offline_count": offline_count}
        
    except Exception as e:
        logger.error("Error cleaning up offline devices", error=str(e))
        return {"error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def validate_device_tokens():
    """Validate device push tokens by sending test notifications."""
    db = SessionLocal()
    try:
        # Get devices with push tokens
        devices_with_tokens = db.query(Device).filter(
            Device.push_token.isnot(None),
            Device.is_enrolled == True
        ).all()
        
        if not devices_with_tokens:
            return {"validated": 0, "invalid": 0}
        
        validated_count = 0
        invalid_count = 0
        invalid_devices = []
        
        # Validate tokens in batches
        batch_size = 100
        for i in range(0, len(devices_with_tokens), batch_size):
            batch = devices_with_tokens[i:i + batch_size]
            
            # Validate each token
            for device in batch:
                try:
                    is_valid = await apns_service.validate_device_token(device.push_token)
                    
                    if is_valid:
                        validated_count += 1
                    else:
                        invalid_count += 1
                        invalid_devices.append(device.device_id)
                        
                        # Clear invalid token
                        device.push_token = None
                        device.push_magic = None
                        
                        logger.warning(
                            "Invalid device token cleared",
                            device_id=device.device_id
                        )
                        
                except Exception as e:
                    logger.error(
                        "Error validating device token",
                        device_id=device.device_id,
                        error=str(e)
                    )
                    invalid_count += 1
            
            # Small delay between batches to avoid rate limiting
            await asyncio.sleep(0.1)
        
        # Commit changes for invalid tokens
        if invalid_count > 0:
            db.commit()
        
        logger.info(
            "Device token validation completed",
            total_devices=len(devices_with_tokens),
            validated=validated_count,
            invalid=invalid_count
        )
        
        return {
            "total_devices": len(devices_with_tokens),
            "validated": validated_count,
            "invalid": invalid_count,
            "invalid_devices": invalid_devices[:10]  # Return first 10 for logging
        }
        
    except Exception as e:
        logger.error("Error validating device tokens", error=str(e))
        return {"error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def sync_device_capabilities():
    """Sync and update device capabilities from check-ins."""
    db = SessionLocal()
    try:
        # Get devices that checked in recently but may need capability updates
        recent_threshold = datetime.utcnow() - timedelta(hours=24)
        
        devices_to_update = db.query(Device).filter(
            Device.last_checkin >= recent_threshold,
            Device.is_enrolled == True
        ).all()
        
        updated_count = 0
        
        for device in devices_to_update:
            try:
                # Here you would implement logic to fetch latest capabilities
                # from the device or update based on platform/OS version
                
                # Example: Update capabilities based on platform and OS version
                updated_capabilities = _get_default_capabilities(device.platform, device.os_version)
                
                if device.capabilities != updated_capabilities:
                    device.capabilities = updated_capabilities
                    updated_count += 1
                    
            except Exception as e:
                logger.error(
                    "Error updating device capabilities",
                    device_id=device.device_id,
                    error=str(e)
                )
        
        if updated_count > 0:
            db.commit()
        
        logger.info(
            "Device capabilities sync completed",
            total_devices=len(devices_to_update),
            updated=updated_count
        )
        
        return {
            "total_devices": len(devices_to_update),
            "updated": updated_count
        }
        
    except Exception as e:
        logger.error("Error syncing device capabilities", error=str(e))
        return {"error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def generate_device_report():
    """Generate device status and health report."""
    db = SessionLocal()
    try:
        device_service = DeviceService(db)
        stats = device_service.get_device_stats()
        
        # Add additional metrics
        now = datetime.utcnow()
        
        # Devices by enrollment status over time
        enrollment_trend = []
        for days_ago in [7, 14, 30]:
            threshold = now - timedelta(days=days_ago)
            enrolled_count = db.query(Device).filter(
                Device.enrolled_at >= threshold,
                Device.is_enrolled == True
            ).count()
            enrollment_trend.append({
                "days_ago": days_ago,
                "enrolled_since": enrolled_count
            })
        
        # Check-in frequency analysis
        checkin_analysis = {
            "last_hour": db.query(Device).filter(
                Device.last_checkin >= now - timedelta(hours=1)
            ).count(),
            "last_24_hours": db.query(Device).filter(
                Device.last_checkin >= now - timedelta(hours=24)
            ).count(),
            "last_week": db.query(Device).filter(
                Device.last_checkin >= now - timedelta(days=7)
            ).count()
        }
        
        report = {
            **stats,
            "enrollment_trend": enrollment_trend,
            "checkin_analysis": checkin_analysis,
            "generated_at": now.isoformat()
        }
        
        logger.info("Device report generated", total_devices=stats["total_devices"])
        
        return report
        
    except Exception as e:
        logger.error("Error generating device report", error=str(e))
        return {"error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def cleanup_stale_devices(stale_threshold_days: int = 90):
    """Clean up devices that haven't been seen for a long time."""
    db = SessionLocal()
    try:
        threshold = datetime.utcnow() - timedelta(days=stale_threshold_days)
        
        # Find stale devices
        stale_devices = db.query(Device).filter(
            or_(
                Device.last_seen < threshold,
                Device.last_seen.is_(None)
            ),
            Device.is_enrolled == True
        ).all()
        
        cleaned_count = 0
        
        for device in stale_devices:
            # Unenroll stale devices
            device.is_enrolled = False
            device.is_online = False
            device.push_token = None
            device.push_magic = None
            cleaned_count += 1
            
            logger.info(
                "Stale device cleaned up",
                device_id=device.device_id,
                last_seen=device.last_seen.isoformat() if device.last_seen else "never"
            )
        
        if cleaned_count > 0:
            db.commit()
        
        logger.info(
            "Stale device cleanup completed",
            threshold_days=stale_threshold_days,
            cleaned_count=cleaned_count
        )
        
        return {"cleaned_count": cleaned_count}
        
    except Exception as e:
        logger.error("Error cleaning up stale devices", error=str(e))
        return {"error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def update_device_metadata(device_id: str, metadata: Dict[str, Any]):
    """Update device metadata asynchronously."""
    db = SessionLocal()
    try:
        device_service = DeviceService(db)
        device = device_service.get_device_by_device_id(device_id)
        
        if not device:
            return {"error": "Device not found"}
        
        # Merge with existing metadata
        if device.metadata:
            device.metadata.update(metadata)
        else:
            device.metadata = metadata
        
        db.commit()
        
        logger.info("Device metadata updated", device_id=device_id)
        
        return {"success": True, "device_id": device_id}
        
    except Exception as e:
        logger.error(
            "Error updating device metadata",
            device_id=device_id,
            error=str(e)
        )
        return {"error": str(e)}
    
    finally:
        db.close()


def _get_default_capabilities(platform: str, os_version: str = None) -> Dict[str, Any]:
    """Get default capabilities based on platform and OS version."""
    
    base_capabilities = {
        "supported_commands": [
            "device_information",
            "device_lock",
            "install_app",
            "remove_app"
        ],
        "supports_push": True,
        "supports_location": False,
        "supports_remote_wipe": False
    }
    
    if platform.lower() == "ios":
        base_capabilities.update({
            "supported_commands": [
                "device_information",
                "device_lock", 
                "device_wipe",
                "install_profile",
                "remove_profile",
                "install_app",
                "remove_app",
                "restrictions",
                "security_info"
            ],
            "supports_location": True,
            "supports_remote_wipe": True,
            "supports_mdm": True
        })
        
        # Add version-specific capabilities
        if os_version and float(os_version.split('.')[0]) >= 15:
            base_capabilities["supports_shortcuts"] = True
            
    elif platform.lower() == "android":
        base_capabilities.update({
            "supported_commands": [
                "device_information",
                "device_lock",
                "device_wipe", 
                "install_app",
                "remove_app",
                "set_password",
                "clear_password"
            ],
            "supports_location": True,
            "supports_remote_wipe": True,
            "supports_work_profile": True
        })
        
    elif platform.lower() == "windows":
        base_capabilities.update({
            "supported_commands": [
                "device_information",
                "install_app",
                "remove_app",
                "sync_settings"
            ],
            "supports_bitlocker": True
        })
        
    elif platform.lower() == "macos":
        base_capabilities.update({
            "supported_commands": [
                "device_information",
                "install_app",
                "remove_app",
                "install_profile",
                "remove_profile"
            ],
            "supports_filevault": True
        })
    
    return base_capabilities