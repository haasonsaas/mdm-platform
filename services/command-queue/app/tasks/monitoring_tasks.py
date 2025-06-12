from typing import Dict, Any, List
from datetime import datetime, timedelta
import structlog

from .celery_app import celery_app
from ..core.database import SessionLocal
from ..core.redis import redis_client
from ..models.device import Device
from ..models.command import Command, CommandStatus
from ..models.queue import CommandQueue
from ..services.device_service import DeviceService
from ..services.command_service import CommandService
from ..services.queue_service import QueueService

logger = structlog.get_logger()


@celery_app.task
def collect_metrics():
    """Collect system metrics and store in Redis."""
    db = SessionLocal()
    try:
        # Collect device metrics
        device_service = DeviceService(db)
        device_stats = device_service.get_device_stats()
        
        # Collect command metrics  
        command_service = CommandService(db)
        command_stats = command_service.get_command_stats()
        
        # Collect queue metrics
        queue_service = QueueService(db)
        queue_stats = queue_service.get_queue_stats()
        
        # System health metrics
        now = datetime.utcnow()
        health_metrics = {
            "timestamp": now.isoformat(),
            "system_status": "healthy",
            "uptime_hours": _calculate_uptime_hours(),
            "memory_usage": _get_memory_usage(),
            "active_workers": _get_active_workers()
        }
        
        # Combine all metrics
        metrics = {
            "timestamp": now.isoformat(),
            "devices": device_stats,
            "commands": command_stats,
            "queues": queue_stats,
            "health": health_metrics
        }
        
        # Store in Redis with timestamp key
        metrics_key = f"metrics:{now.strftime('%Y%m%d_%H%M')}"
        await redis_client.set(metrics_key, metrics, ex=86400)  # Keep for 24 hours
        
        # Store latest metrics
        await redis_client.set("metrics:latest", metrics, ex=3600)
        
        # Update time series data
        await _update_time_series_metrics(metrics)
        
        logger.info("Metrics collected and stored")
        
        return {"status": "success", "timestamp": now.isoformat()}
        
    except Exception as e:
        logger.error("Error collecting metrics", error=str(e))
        return {"error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def health_check():
    """Perform system health check."""
    db = SessionLocal()
    try:
        health_status = {
            "timestamp": datetime.utcnow().isoformat(),
            "overall_status": "healthy",
            "checks": {}
        }
        
        # Database connectivity check
        try:
            db.execute("SELECT 1")
            health_status["checks"]["database"] = {"status": "healthy", "response_time_ms": 0}
        except Exception as e:
            health_status["checks"]["database"] = {"status": "unhealthy", "error": str(e)}
            health_status["overall_status"] = "unhealthy"
        
        # Redis connectivity check
        try:
            start_time = datetime.utcnow()
            await redis_client.ping()
            response_time = (datetime.utcnow() - start_time).total_seconds() * 1000
            health_status["checks"]["redis"] = {"status": "healthy", "response_time_ms": response_time}
        except Exception as e:
            health_status["checks"]["redis"] = {"status": "unhealthy", "error": str(e)}
            health_status["overall_status"] = "unhealthy"
        
        # APNs connectivity check
        try:
            from ..services.apns_service import apns_service
            if apns_service._initialized:
                health_status["checks"]["apns"] = {"status": "healthy", "initialized": True}
            else:
                health_status["checks"]["apns"] = {"status": "warning", "initialized": False}
        except Exception as e:
            health_status["checks"]["apns"] = {"status": "unhealthy", "error": str(e)}
        
        # Queue processing check
        try:
            recent_threshold = datetime.utcnow() - timedelta(minutes=10)
            recent_processing = db.query(CommandQueue).filter(
                CommandQueue.last_processed_at >= recent_threshold
            ).count()
            
            if recent_processing > 0:
                health_status["checks"]["queue_processing"] = {"status": "healthy", "recent_activity": True}
            else:
                health_status["checks"]["queue_processing"] = {"status": "warning", "recent_activity": False}
                
        except Exception as e:
            health_status["checks"]["queue_processing"] = {"status": "unhealthy", "error": str(e)}
        
        # Command processing rate check
        try:
            recent_commands = db.query(Command).filter(
                Command.created_at >= datetime.utcnow() - timedelta(hours=1)
            ).count()
            
            completed_commands = db.query(Command).filter(
                Command.completed_at >= datetime.utcnow() - timedelta(hours=1),
                Command.status == CommandStatus.COMPLETED
            ).count()
            
            processing_rate = (completed_commands / recent_commands * 100) if recent_commands > 0 else 100
            
            health_status["checks"]["command_processing"] = {
                "status": "healthy" if processing_rate >= 80 else "warning",
                "processing_rate_percent": processing_rate,
                "recent_commands": recent_commands,
                "completed_commands": completed_commands
            }
            
        except Exception as e:
            health_status["checks"]["command_processing"] = {"status": "unhealthy", "error": str(e)}
        
        # Store health check results
        await redis_client.set("health:latest", health_status, ex=600)  # Keep for 10 minutes
        
        # Log health issues
        if health_status["overall_status"] != "healthy":
            logger.warning("System health check failed", health_status=health_status)
        else:
            logger.info("System health check passed")
        
        return health_status
        
    except Exception as e:
        logger.error("Error performing health check", error=str(e))
        return {"error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def generate_reports():
    """Generate daily operational reports."""
    db = SessionLocal()
    try:
        now = datetime.utcnow()
        yesterday = now - timedelta(days=1)
        
        # Device report
        device_report = {
            "period": "24h",
            "start_time": yesterday.isoformat(),
            "end_time": now.isoformat()
        }
        
        # New enrollments
        new_enrollments = db.query(Device).filter(
            Device.enrolled_at >= yesterday,
            Device.enrolled_at < now
        ).count()
        
        # Device check-ins
        checkins = db.query(Device).filter(
            Device.last_checkin >= yesterday,
            Device.last_checkin < now
        ).count()
        
        device_report.update({
            "new_enrollments": new_enrollments,
            "total_checkins": checkins,
            "active_devices": db.query(Device).filter(Device.is_online == True).count()
        })
        
        # Command report
        command_report = {
            "period": "24h",
            "start_time": yesterday.isoformat(),
            "end_time": now.isoformat()
        }
        
        # Command statistics
        total_commands = db.query(Command).filter(
            Command.created_at >= yesterday,
            Command.created_at < now
        ).count()
        
        completed_commands = db.query(Command).filter(
            Command.created_at >= yesterday,
            Command.created_at < now,
            Command.status == CommandStatus.COMPLETED
        ).count()
        
        failed_commands = db.query(Command).filter(
            Command.created_at >= yesterday,
            Command.created_at < now,
            Command.status == CommandStatus.FAILED
        ).count()
        
        success_rate = (completed_commands / total_commands * 100) if total_commands > 0 else 0
        
        command_report.update({
            "total_commands": total_commands,
            "completed_commands": completed_commands,
            "failed_commands": failed_commands,
            "success_rate": success_rate
        })
        
        # Queue performance report
        queue_report = {}
        active_queues = db.query(CommandQueue).filter(CommandQueue.is_active == True).all()
        
        for queue in active_queues:
            queue_service = QueueService(db)
            queue_metrics = queue_service.get_queue_performance_metrics(queue.id)
            queue_report[queue.name] = queue_metrics
        
        # Combine reports
        daily_report = {
            "generated_at": now.isoformat(),
            "report_date": yesterday.strftime("%Y-%m-%d"),
            "devices": device_report,
            "commands": command_report,
            "queues": queue_report
        }
        
        # Store report
        report_key = f"report:daily:{yesterday.strftime('%Y%m%d')}"
        await redis_client.set(report_key, daily_report, ex=2592000)  # Keep for 30 days
        
        logger.info(
            "Daily report generated",
            report_date=yesterday.strftime("%Y-%m-%d"),
            total_commands=total_commands,
            success_rate=success_rate
        )
        
        return daily_report
        
    except Exception as e:
        logger.error("Error generating reports", error=str(e))
        return {"error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def cleanup_old_metrics(retention_days: int = 7):
    """Clean up old metrics data from Redis."""
    try:
        cutoff_date = datetime.utcnow() - timedelta(days=retention_days)
        
        # Get all metric keys
        pattern = "metrics:*"
        keys = await redis_client.redis.keys(pattern)
        
        deleted_count = 0
        
        for key in keys:
            # Extract date from key (format: metrics:YYYYMMDD_HHMM)
            try:
                if key.startswith("metrics:") and "_" in key:
                    date_part = key.split(":")[1].split("_")[0]
                    key_date = datetime.strptime(date_part, "%Y%m%d")
                    
                    if key_date < cutoff_date:
                        await redis_client.delete(key)
                        deleted_count += 1
                        
            except (ValueError, IndexError):
                # Skip keys that don't match expected format
                continue
        
        logger.info(
            "Old metrics cleanup completed",
            retention_days=retention_days,
            deleted_count=deleted_count
        )
        
        return {"deleted_count": deleted_count}
        
    except Exception as e:
        logger.error("Error cleaning up old metrics", error=str(e))
        return {"error": str(e)}


@celery_app.task
def alert_on_anomalies():
    """Monitor for system anomalies and send alerts."""
    try:
        # Get latest metrics
        latest_metrics = await redis_client.get_json("metrics:latest")
        
        if not latest_metrics:
            logger.warning("No recent metrics found for anomaly detection")
            return {"status": "no_data"}
        
        alerts = []
        
        # Check device enrollment rate
        device_stats = latest_metrics.get("devices", {})
        enrollment_rate = device_stats.get("enrollment_rate", 0)
        
        if enrollment_rate < 50:  # Less than 50% enrolled
            alerts.append({
                "type": "low_enrollment",
                "severity": "warning",
                "message": f"Device enrollment rate is low: {enrollment_rate:.1f}%"
            })
        
        # Check command success rate
        command_stats = latest_metrics.get("commands", {})
        success_rate = command_stats.get("success_rate", 0)
        
        if success_rate < 80:  # Less than 80% success rate
            alerts.append({
                "type": "low_success_rate",
                "severity": "critical" if success_rate < 60 else "warning",
                "message": f"Command success rate is low: {success_rate:.1f}%"
            })
        
        # Check for high failure rates in queues
        queue_stats = latest_metrics.get("queues", {})
        avg_success_rate = queue_stats.get("average_success_rate", 0)
        
        if avg_success_rate < 70:
            alerts.append({
                "type": "queue_performance",
                "severity": "warning",
                "message": f"Average queue success rate is low: {avg_success_rate:.1f}%"
            })
        
        # Check for system health issues
        health_stats = latest_metrics.get("health", {})
        if health_stats.get("system_status") != "healthy":
            alerts.append({
                "type": "system_health",
                "severity": "critical",
                "message": "System health check failed"
            })
        
        # Store alerts if any
        if alerts:
            alert_data = {
                "timestamp": datetime.utcnow().isoformat(),
                "alerts": alerts
            }
            
            await redis_client.set("alerts:latest", alert_data, ex=3600)
            
            # Publish alerts for real-time notifications
            await redis_client.publish("system_alerts", alert_data)
            
            logger.warning("System anomalies detected", alert_count=len(alerts))
        
        return {"alert_count": len(alerts), "alerts": alerts}
        
    except Exception as e:
        logger.error("Error in anomaly detection", error=str(e))
        return {"error": str(e)}


async def _update_time_series_metrics(metrics: Dict[str, Any]):
    """Update time series metrics for trending."""
    try:
        timestamp = int(datetime.utcnow().timestamp())
        
        # Device metrics
        device_stats = metrics.get("devices", {})
        await redis_client.redis.zadd(
            "timeseries:devices:total",
            {timestamp: device_stats.get("total_devices", 0)}
        )
        await redis_client.redis.zadd(
            "timeseries:devices:online", 
            {timestamp: device_stats.get("online_devices", 0)}
        )
        
        # Command metrics
        command_stats = metrics.get("commands", {})
        await redis_client.redis.zadd(
            "timeseries:commands:total",
            {timestamp: command_stats.get("total_commands", 0)}
        )
        await redis_client.redis.zadd(
            "timeseries:commands:success_rate",
            {timestamp: command_stats.get("success_rate", 0)}
        )
        
        # Trim old data (keep last 7 days)
        cutoff = timestamp - (7 * 24 * 3600)
        for key in [
            "timeseries:devices:total",
            "timeseries:devices:online", 
            "timeseries:commands:total",
            "timeseries:commands:success_rate"
        ]:
            await redis_client.redis.zremrangebyscore(key, 0, cutoff)
            
    except Exception as e:
        logger.error("Error updating time series metrics", error=str(e))


def _calculate_uptime_hours() -> float:
    """Calculate system uptime in hours."""
    # This is a simplified calculation - in production you'd track actual startup time
    return 24.0  # Placeholder


def _get_memory_usage() -> Dict[str, Any]:
    """Get memory usage statistics."""
    try:
        import psutil
        memory = psutil.virtual_memory()
        return {
            "total_gb": round(memory.total / (1024**3), 2),
            "used_gb": round(memory.used / (1024**3), 2),
            "percent": memory.percent
        }
    except ImportError:
        return {"error": "psutil not available"}


def _get_active_workers() -> int:
    """Get count of active Celery workers."""
    try:
        from .celery_app import celery_app
        inspect = celery_app.control.inspect()
        stats = inspect.stats()
        return len(stats) if stats else 0
    except Exception:
        return 0