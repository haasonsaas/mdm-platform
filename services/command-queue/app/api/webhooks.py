from fastapi import APIRouter, Depends, HTTPException, Request, BackgroundTasks
from sqlalchemy.orm import Session
from typing import Dict, Any
import structlog

from ..core.database import get_db
from ..core.redis import redis_client
from ..services.command_service import CommandService
from ..services.device_service import DeviceService

router = APIRouter(prefix="/webhooks", tags=["webhooks"])
logger = structlog.get_logger()


@router.post("/device/checkin")
async def device_checkin_webhook(
    request: Request,
    background_tasks: BackgroundTasks,
    db: Session = Depends(get_db)
):
    """Handle device check-in webhook."""
    try:
        data = await request.json()
        device_id = data.get("device_id")
        
        if not device_id:
            raise HTTPException(status_code=400, detail="device_id is required")
        
        device_service = DeviceService(db)
        checkin_data = data.get("data", {})
        
        device = await device_service.checkin_device(device_id, checkin_data)
        
        if not device:
            raise HTTPException(status_code=404, detail="Device not found")
        
        logger.info("Device check-in webhook processed", device_id=device_id)
        
        return {
            "status": "success",
            "device_id": device_id,
            "last_seen": device.last_seen.isoformat()
        }
        
    except Exception as e:
        logger.error("Error processing device check-in webhook", error=str(e))
        raise HTTPException(status_code=500, detail="Internal server error")


@router.post("/command/response")
async def command_response_webhook(
    request: Request,
    db: Session = Depends(get_db)
):
    """Handle command response webhook from devices."""
    try:
        data = await request.json()
        command_id = data.get("command_id")
        
        if not command_id:
            raise HTTPException(status_code=400, detail="command_id is required")
        
        command_service = CommandService(db)
        
        response_type = data.get("type", "result")
        response_data = data.get("data", {})
        message = data.get("message")
        
        success = await command_service.process_command_response(
            UUID(command_id), response_type, response_data, message
        )
        
        if not success:
            raise HTTPException(status_code=404, detail="Command not found")
        
        logger.info(
            "Command response webhook processed",
            command_id=command_id,
            response_type=response_type
        )
        
        return {
            "status": "success",
            "command_id": command_id,
            "response_type": response_type
        }
        
    except Exception as e:
        logger.error("Error processing command response webhook", error=str(e))
        raise HTTPException(status_code=500, detail="Internal server error")


@router.post("/apns/feedback")
async def apns_feedback_webhook(request: Request, db: Session = Depends(get_db)):
    """Handle APNs feedback for invalid tokens."""
    try:
        data = await request.json()
        feedback_items = data.get("feedback", [])
        
        device_service = DeviceService(db)
        processed_count = 0
        
        for item in feedback_items:
            device_token = item.get("device_token")
            timestamp = item.get("timestamp")
            
            if not device_token:
                continue
            
            # Find device with this token
            device = db.query(Device).filter(
                Device.push_token == device_token
            ).first()
            
            if device:
                # Clear invalid token
                device.push_token = None
                device.push_magic = None
                processed_count += 1
                
                logger.warning(
                    "Cleared invalid push token from APNs feedback",
                    device_id=device.device_id,
                    feedback_timestamp=timestamp
                )
        
        if processed_count > 0:
            db.commit()
        
        logger.info("APNs feedback processed", processed_count=processed_count)
        
        return {
            "status": "success",
            "processed_count": processed_count
        }
        
    except Exception as e:
        logger.error("Error processing APNs feedback", error=str(e))
        raise HTTPException(status_code=500, detail="Internal server error")


@router.post("/mdm/authenticate")
async def mdm_authenticate_webhook(
    request: Request,
    db: Session = Depends(get_db)
):
    """Handle MDM authentication webhook."""
    try:
        data = await request.json()
        device_id = data.get("device_id")
        
        if not device_id:
            raise HTTPException(status_code=400, detail="device_id is required")
        
        device_service = DeviceService(db)
        device = device_service.get_device_by_device_id(device_id)
        
        if not device:
            raise HTTPException(status_code=404, detail="Device not found")
        
        # Update device authentication status
        device.update_last_seen()
        
        # Extract authentication data
        auth_data = {
            "authenticated_at": datetime.utcnow().isoformat(),
            "auth_method": data.get("auth_method", "certificate"),
            "certificate_info": data.get("certificate_info"),
        }
        
        # Update device metadata
        if device.metadata:
            device.metadata.update({"authentication": auth_data})
        else:
            device.metadata = {"authentication": auth_data}
        
        db.commit()
        
        logger.info("MDM authentication processed", device_id=device_id)
        
        return {
            "status": "authenticated",
            "device_id": device_id
        }
        
    except Exception as e:
        logger.error("Error processing MDM authentication", error=str(e))
        raise HTTPException(status_code=500, detail="Internal server error")


@router.post("/system/alert")
async def system_alert_webhook(request: Request):
    """Handle system alerts and notifications."""
    try:
        data = await request.json()
        alert_type = data.get("type")
        severity = data.get("severity", "info")
        message = data.get("message")
        
        alert_data = {
            "timestamp": datetime.utcnow().isoformat(),
            "type": alert_type,
            "severity": severity,
            "message": message,
            "data": data.get("data", {})
        }
        
        # Store alert in Redis
        await redis_client.set(
            f"alert:{alert_type}:{int(datetime.utcnow().timestamp())}",
            alert_data,
            ex=86400  # Keep for 24 hours
        )
        
        # Publish alert for real-time notifications
        await redis_client.publish("system_alerts", alert_data)
        
        logger.info(
            "System alert processed",
            alert_type=alert_type,
            severity=severity
        )
        
        return {
            "status": "processed",
            "alert_type": alert_type
        }
        
    except Exception as e:
        logger.error("Error processing system alert", error=str(e))
        raise HTTPException(status_code=500, detail="Internal server error")


@router.post("/queue/status")
async def queue_status_webhook(request: Request):
    """Handle queue status updates."""
    try:
        data = await request.json()
        queue_id = data.get("queue_id")
        status = data.get("status")
        
        status_data = {
            "timestamp": datetime.utcnow().isoformat(),
            "queue_id": queue_id,
            "status": status,
            "metrics": data.get("metrics", {})
        }
        
        # Store queue status
        await redis_client.set(
            f"queue_status:{queue_id}",
            status_data,
            ex=3600  # Keep for 1 hour
        )
        
        # Publish status update
        await redis_client.publish("queue_status", status_data)
        
        logger.info("Queue status update processed", queue_id=queue_id, status=status)
        
        return {
            "status": "processed",
            "queue_id": queue_id
        }
        
    except Exception as e:
        logger.error("Error processing queue status", error=str(e))
        raise HTTPException(status_code=500, detail="Internal server error")


@router.post("/external/integration/{integration_name}")
async def external_integration_webhook(
    integration_name: str,
    request: Request,
    background_tasks: BackgroundTasks
):
    """Handle webhooks from external integrations."""
    try:
        data = await request.json()
        
        # Store webhook data for processing
        webhook_data = {
            "integration": integration_name,
            "timestamp": datetime.utcnow().isoformat(),
            "data": data,
            "headers": dict(request.headers)
        }
        
        # Store in Redis for processing
        webhook_key = f"webhook:{integration_name}:{int(datetime.utcnow().timestamp())}"
        await redis_client.set(webhook_key, webhook_data, ex=3600)
        
        # Queue for background processing if needed
        background_tasks.add_task(_process_external_webhook, integration_name, data)
        
        logger.info(
            "External webhook received",
            integration=integration_name,
            data_keys=list(data.keys()) if isinstance(data, dict) else "non-dict"
        )
        
        return {
            "status": "received",
            "integration": integration_name
        }
        
    except Exception as e:
        logger.error(
            "Error processing external webhook",
            integration=integration_name,
            error=str(e)
        )
        raise HTTPException(status_code=500, detail="Internal server error")


async def _process_external_webhook(integration_name: str, data: Dict[str, Any]):
    """Process external webhook data in background."""
    try:
        # Implement integration-specific processing logic here
        
        if integration_name == "monitoring":
            # Handle monitoring system webhooks
            await _process_monitoring_webhook(data)
        elif integration_name == "security":
            # Handle security system webhooks
            await _process_security_webhook(data)
        else:
            logger.warning(
                "Unknown integration webhook",
                integration=integration_name
            )
        
    except Exception as e:
        logger.error(
            "Error in background webhook processing",
            integration=integration_name,
            error=str(e)
        )


async def _process_monitoring_webhook(data: Dict[str, Any]):
    """Process monitoring system webhooks."""
    event_type = data.get("event_type")
    
    if event_type == "alert":
        # Convert monitoring alert to system alert
        alert_data = {
            "type": "monitoring_alert",
            "severity": data.get("severity", "warning"),
            "message": data.get("message"),
            "data": data
        }
        
        await redis_client.publish("system_alerts", alert_data)


async def _process_security_webhook(data: Dict[str, Any]):
    """Process security system webhooks."""
    event_type = data.get("event_type")
    
    if event_type == "security_incident":
        # Handle security incidents
        alert_data = {
            "type": "security_incident",
            "severity": "critical",
            "message": f"Security incident detected: {data.get('description')}",
            "data": data
        }
        
        await redis_client.publish("system_alerts", alert_data)