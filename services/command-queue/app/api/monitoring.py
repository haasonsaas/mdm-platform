from fastapi import APIRouter, Depends, WebSocket, WebSocketDisconnect
from typing import Dict, Any, List
import json
import asyncio
import structlog

from ..core.redis import redis_client

router = APIRouter(prefix="/monitoring", tags=["monitoring"])
logger = structlog.get_logger()


# WebSocket connection manager
class ConnectionManager:
    """Manage WebSocket connections for real-time updates."""
    
    def __init__(self):
        self.active_connections: List[WebSocket] = []
        self.subscriptions: Dict[str, List[WebSocket]] = {}
    
    async def connect(self, websocket: WebSocket, client_id: str = None):
        """Accept new WebSocket connection."""
        await websocket.accept()
        self.active_connections.append(websocket)
        logger.info("WebSocket connected", client_id=client_id)
    
    def disconnect(self, websocket: WebSocket):
        """Remove WebSocket connection."""
        self.active_connections.remove(websocket)
        
        # Remove from subscriptions
        for channel, connections in self.subscriptions.items():
            if websocket in connections:
                connections.remove(websocket)
    
    async def send_personal_message(self, message: str, websocket: WebSocket):
        """Send message to specific connection."""
        try:
            await websocket.send_text(message)
        except Exception as e:
            logger.error("Error sending WebSocket message", error=str(e))
            self.disconnect(websocket)
    
    async def broadcast(self, message: str, channel: str = None):
        """Broadcast message to all connections or channel subscribers."""
        connections = self.subscriptions.get(channel, []) if channel else self.active_connections
        
        for connection in connections.copy():
            try:
                await connection.send_text(message)
            except Exception as e:
                logger.error("Error broadcasting WebSocket message", error=str(e))
                self.disconnect(connection)
    
    def subscribe(self, websocket: WebSocket, channel: str):
        """Subscribe connection to a channel."""
        if channel not in self.subscriptions:
            self.subscriptions[channel] = []
        
        if websocket not in self.subscriptions[channel]:
            self.subscriptions[channel].append(websocket)
            logger.info("WebSocket subscribed to channel", channel=channel)


# Global connection manager
manager = ConnectionManager()


@router.websocket("/ws/{client_id}")
async def websocket_endpoint(websocket: WebSocket, client_id: str):
    """WebSocket endpoint for real-time monitoring."""
    await manager.connect(websocket, client_id)
    
    try:
        while True:
            # Receive messages from client
            data = await websocket.receive_text()
            message = json.loads(data)
            
            action = message.get("action")
            
            if action == "subscribe":
                # Subscribe to specific channels
                channels = message.get("channels", [])
                for channel in channels:
                    manager.subscribe(websocket, channel)
                
                await manager.send_personal_message(
                    json.dumps({
                        "type": "subscription_confirmed",
                        "channels": channels
                    }),
                    websocket
                )
            
            elif action == "unsubscribe":
                # Unsubscribe from channels
                channels = message.get("channels", [])
                for channel in channels:
                    if channel in manager.subscriptions:
                        if websocket in manager.subscriptions[channel]:
                            manager.subscriptions[channel].remove(websocket)
            
            elif action == "ping":
                # Respond to ping with pong
                await manager.send_personal_message(
                    json.dumps({"type": "pong"}),
                    websocket
                )
    
    except WebSocketDisconnect:
        manager.disconnect(websocket)
        logger.info("WebSocket disconnected", client_id=client_id)
    except Exception as e:
        logger.error("WebSocket error", client_id=client_id, error=str(e))
        manager.disconnect(websocket)


@router.get("/metrics/latest")
async def get_latest_metrics():
    """Get the latest system metrics."""
    try:
        metrics = await redis_client.get_json("metrics:latest")
        
        if not metrics:
            return {"error": "No recent metrics available"}
        
        return metrics
        
    except Exception as e:
        logger.error("Error retrieving latest metrics", error=str(e))
        return {"error": "Failed to retrieve metrics"}


@router.get("/health")
async def get_health_status():
    """Get current system health status."""
    try:
        health = await redis_client.get_json("health:latest")
        
        if not health:
            return {"status": "unknown", "message": "No recent health check data"}
        
        return health
        
    except Exception as e:
        logger.error("Error retrieving health status", error=str(e))
        return {"error": "Failed to retrieve health status"}


@router.get("/alerts")
async def get_recent_alerts(limit: int = 50):
    """Get recent system alerts."""
    try:
        # Get alert keys from Redis
        alert_keys = await redis_client.redis.keys("alert:*")
        alert_keys.sort(reverse=True)  # Most recent first
        
        alerts = []
        for key in alert_keys[:limit]:
            alert_data = await redis_client.get_json(key)
            if alert_data:
                alerts.append(alert_data)
        
        return {"alerts": alerts, "total": len(alerts)}
        
    except Exception as e:
        logger.error("Error retrieving alerts", error=str(e))
        return {"error": "Failed to retrieve alerts"}


@router.get("/timeseries/{metric}")
async def get_timeseries_data(
    metric: str,
    hours: int = 24
):
    """Get time series data for a metric."""
    try:
        # Calculate time range
        import time
        end_time = int(time.time())
        start_time = end_time - (hours * 3600)
        
        # Get data from Redis sorted set
        key = f"timeseries:{metric}"
        data = await redis_client.redis.zrangebyscore(
            key, start_time, end_time, withscores=True
        )
        
        # Format data for frontend
        timeseries = [
            {"timestamp": int(timestamp), "value": float(value)}
            for value, timestamp in data
        ]
        
        return {
            "metric": metric,
            "data": timeseries,
            "start_time": start_time,
            "end_time": end_time
        }
        
    except Exception as e:
        logger.error("Error retrieving timeseries data", metric=metric, error=str(e))
        return {"error": "Failed to retrieve timeseries data"}


@router.get("/reports/daily/{date}")
async def get_daily_report(date: str):
    """Get daily report for specific date (YYYY-MM-DD)."""
    try:
        # Convert date format
        date_key = date.replace("-", "")
        report_key = f"report:daily:{date_key}"
        
        report = await redis_client.get_json(report_key)
        
        if not report:
            return {"error": f"No report found for date {date}"}
        
        return report
        
    except Exception as e:
        logger.error("Error retrieving daily report", date=date, error=str(e))
        return {"error": "Failed to retrieve daily report"}


@router.get("/dashboard/summary")
async def get_dashboard_summary():
    """Get summary data for monitoring dashboard."""
    try:
        # Get latest metrics
        metrics = await redis_client.get_json("metrics:latest")
        health = await redis_client.get_json("health:latest")
        
        if not metrics:
            return {"error": "No metrics data available"}
        
        # Recent alerts count
        alert_keys = await redis_client.redis.keys("alert:*")
        recent_alerts = len(alert_keys)
        
        # System status
        system_status = "healthy"
        if health:
            system_status = health.get("overall_status", "unknown")
        
        summary = {
            "system_status": system_status,
            "total_devices": metrics.get("devices", {}).get("total_devices", 0),
            "online_devices": metrics.get("devices", {}).get("online_devices", 0),
            "total_commands": metrics.get("commands", {}).get("total_commands", 0),
            "command_success_rate": metrics.get("commands", {}).get("success_rate", 0),
            "active_queues": metrics.get("queues", {}).get("active_queues", 0),
            "recent_alerts": recent_alerts,
            "last_updated": metrics.get("timestamp")
        }
        
        return summary
        
    except Exception as e:
        logger.error("Error creating dashboard summary", error=str(e))
        return {"error": "Failed to create dashboard summary"}


# Background task to publish real-time updates
async def start_redis_subscribers():
    """Start Redis subscribers for real-time updates."""
    
    async def device_updates_subscriber():
        """Subscribe to device updates."""
        pubsub = await redis_client.subscribe("device_updates")
        
        async for message in pubsub.listen():
            if message["type"] == "message":
                try:
                    data = json.loads(message["data"])
                    update_message = json.dumps({
                        "type": "device_update",
                        "data": data
                    })
                    
                    await manager.broadcast(update_message, "device_updates")
                    
                except Exception as e:
                    logger.error("Error processing device update", error=str(e))
    
    async def command_updates_subscriber():
        """Subscribe to command updates."""
        pubsub = await redis_client.subscribe("command_updates")
        
        async for message in pubsub.listen():
            if message["type"] == "message":
                try:
                    data = json.loads(message["data"])
                    update_message = json.dumps({
                        "type": "command_update",
                        "data": data
                    })
                    
                    await manager.broadcast(update_message, "command_updates")
                    
                except Exception as e:
                    logger.error("Error processing command update", error=str(e))
    
    async def alert_subscriber():
        """Subscribe to system alerts."""
        pubsub = await redis_client.subscribe("system_alerts")
        
        async for message in pubsub.listen():
            if message["type"] == "message":
                try:
                    data = json.loads(message["data"])
                    alert_message = json.dumps({
                        "type": "alert",
                        "data": data
                    })
                    
                    await manager.broadcast(alert_message, "alerts")
                    
                except Exception as e:
                    logger.error("Error processing alert", error=str(e))
    
    async def queue_status_subscriber():
        """Subscribe to queue status updates."""
        pubsub = await redis_client.subscribe("queue_status")
        
        async for message in pubsub.listen():
            if message["type"] == "message":
                try:
                    data = json.loads(message["data"])
                    status_message = json.dumps({
                        "type": "queue_status",
                        "data": data
                    })
                    
                    await manager.broadcast(status_message, "queue_status")
                    
                except Exception as e:
                    logger.error("Error processing queue status", error=str(e))
    
    # Start all subscribers concurrently
    await asyncio.gather(
        device_updates_subscriber(),
        command_updates_subscriber(),
        alert_subscriber(),
        queue_status_subscriber()
    )


@router.on_event("startup")
async def startup_monitoring():
    """Initialize monitoring subsystem."""
    logger.info("Starting monitoring subsystem")
    
    # Start Redis subscribers in background
    asyncio.create_task(start_redis_subscribers())


@router.get("/performance/queues")
async def get_queue_performance():
    """Get performance metrics for all queues."""
    try:
        # Get queue performance data from Redis
        queue_keys = await redis_client.redis.keys("queue_status:*")
        queue_performance = {}
        
        for key in queue_keys:
            queue_data = await redis_client.get_json(key)
            if queue_data:
                queue_id = key.split(":")[-1]
                queue_performance[queue_id] = queue_data
        
        return {"queues": queue_performance}
        
    except Exception as e:
        logger.error("Error retrieving queue performance", error=str(e))
        return {"error": "Failed to retrieve queue performance"}


@router.post("/alerts/acknowledge/{alert_id}")
async def acknowledge_alert(alert_id: str):
    """Acknowledge a system alert."""
    try:
        # Find and update alert
        alert_keys = await redis_client.redis.keys(f"alert:*:{alert_id}")
        
        if not alert_keys:
            return {"error": "Alert not found"}
        
        alert_key = alert_keys[0]
        alert_data = await redis_client.get_json(alert_key)
        
        if alert_data:
            alert_data["acknowledged"] = True
            alert_data["acknowledged_at"] = datetime.utcnow().isoformat()
            
            await redis_client.set(alert_key, alert_data, ex=86400)
            
            # Broadcast acknowledgment
            ack_message = json.dumps({
                "type": "alert_acknowledged",
                "alert_id": alert_id
            })
            
            await manager.broadcast(ack_message, "alerts")
            
            return {"status": "acknowledged", "alert_id": alert_id}
        
        return {"error": "Alert data not found"}
        
    except Exception as e:
        logger.error("Error acknowledging alert", alert_id=alert_id, error=str(e))
        return {"error": "Failed to acknowledge alert"}


@router.get("/status/system")
async def get_system_status():
    """Get comprehensive system status."""
    try:
        # Get all status components
        health = await redis_client.get_json("health:latest")
        metrics = await redis_client.get_json("metrics:latest")
        
        # Check component health
        components = {}
        
        if health and "checks" in health:
            for component, status in health["checks"].items():
                components[component] = {
                    "status": status.get("status", "unknown"),
                    "details": status
                }
        
        # Overall system status
        overall_status = "healthy"
        if health:
            overall_status = health.get("overall_status", "unknown")
        
        return {
            "overall_status": overall_status,
            "components": components,
            "last_check": health.get("timestamp") if health else None,
            "metrics_updated": metrics.get("timestamp") if metrics else None
        }
        
    except Exception as e:
        logger.error("Error retrieving system status", error=str(e))
        return {"error": "Failed to retrieve system status"}