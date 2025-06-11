from celery import Celery
from celery.schedules import crontab
import structlog

from ..core.config import settings

logger = structlog.get_logger()

# Create Celery app
celery_app = Celery(
    "device_command_queue",
    broker=settings.CELERY_BROKER_URL,
    backend=settings.CELERY_RESULT_BACKEND,
    include=[
        "app.tasks.command_tasks",
        "app.tasks.device_tasks", 
        "app.tasks.monitoring_tasks"
    ]
)

# Celery configuration
celery_app.conf.update(
    task_serializer="json",
    accept_content=["json"],
    result_serializer="json",
    timezone="UTC",
    enable_utc=True,
    task_track_started=True,
    task_time_limit=300,  # 5 minutes
    task_soft_time_limit=240,  # 4 minutes
    worker_prefetch_multiplier=1,
    result_expires=3600,  # 1 hour
    task_routes={
        "app.tasks.command_tasks.*": {"queue": "commands"},
        "app.tasks.device_tasks.*": {"queue": "devices"},
        "app.tasks.monitoring_tasks.*": {"queue": "monitoring"},
    },
    beat_schedule={
        # Process command queues every 30 seconds
        "process-command-queues": {
            "task": "app.tasks.command_tasks.process_all_queues",
            "schedule": 30.0,
        },
        # Retry failed commands every 2 minutes
        "retry-failed-commands": {
            "task": "app.tasks.command_tasks.retry_failed_commands",
            "schedule": 120.0,
        },
        # Process scheduled commands every minute
        "process-scheduled-commands": {
            "task": "app.tasks.command_tasks.process_scheduled_commands",
            "schedule": 60.0,
        },
        # Cleanup expired commands every 15 minutes
        "cleanup-expired-commands": {
            "task": "app.tasks.command_tasks.cleanup_expired_commands",
            "schedule": 900.0,
        },
        # Cleanup offline devices every hour
        "cleanup-offline-devices": {
            "task": "app.tasks.device_tasks.cleanup_offline_devices",
            "schedule": 3600.0,
        },
        # Validate device tokens daily
        "validate-device-tokens": {
            "task": "app.tasks.device_tasks.validate_device_tokens",
            "schedule": crontab(hour=2, minute=0),  # 2 AM daily
        },
        # Collect metrics every 5 minutes
        "collect-metrics": {
            "task": "app.tasks.monitoring_tasks.collect_metrics",
            "schedule": 300.0,
        },
        # Generate daily reports
        "generate-daily-reports": {
            "task": "app.tasks.monitoring_tasks.generate_reports",
            "schedule": crontab(hour=6, minute=0),  # 6 AM daily
        },
        # Health check every 2 minutes
        "health-check": {
            "task": "app.tasks.monitoring_tasks.health_check",
            "schedule": 120.0,
        },
    },
)

# Task error handling
@celery_app.task(bind=True)
def debug_task(self):
    """Debug task for testing Celery setup."""
    logger.info(f"Request: {self.request!r}")
    return "Celery is working!"


# Task failure handler
@celery_app.task(bind=True)
def task_failure_handler(self, task_id, error, traceback):
    """Handle task failures."""
    logger.error(
        "Task failed",
        task_id=task_id,
        error=str(error),
        traceback=traceback
    )


# Configure error handling
celery_app.conf.task_annotations = {
    "*": {"on_failure": task_failure_handler}
}