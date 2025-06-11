from celery import group
from typing import List, Optional
from uuid import UUID
from datetime import datetime, timedelta
import structlog

from .celery_app import celery_app
from ..core.database import SessionLocal
from ..models.command import Command, CommandStatus
from ..models.queue import CommandQueue
from ..services.command_service import CommandService
from ..services.queue_service import QueueService
from ..services.apns_service import apns_service

logger = structlog.get_logger()


@celery_app.task(bind=True, max_retries=3)
def send_command_task(self, command_id: str):
    """Send a single command to device."""
    db = SessionLocal()
    try:
        command_service = CommandService(db)
        success = await command_service.send_command(UUID(command_id))
        
        if not success:
            # Retry with exponential backoff
            raise self.retry(countdown=60 * (2 ** self.request.retries))
        
        logger.info("Command sent successfully", command_id=command_id)
        return {"success": True, "command_id": command_id}
        
    except Exception as e:
        logger.error(
            "Failed to send command",
            command_id=command_id,
            error=str(e),
            retry_count=self.request.retries
        )
        
        if self.request.retries >= self.max_retries:
            # Mark command as failed after max retries
            db = SessionLocal()
            try:
                command = db.query(Command).filter(Command.id == UUID(command_id)).first()
                if command:
                    command.mark_as_failed(f"Max retries exceeded: {str(e)}")
                    db.commit()
            finally:
                db.close()
        
        raise self.retry(countdown=60 * (2 ** self.request.retries))
    
    finally:
        db.close()


@celery_app.task
def process_command_queue(queue_id: str):
    """Process commands in a specific queue."""
    db = SessionLocal()
    try:
        queue_service = QueueService(db)
        result = await queue_service.process_queue(UUID(queue_id))
        
        logger.info(
            "Queue processed",
            queue_id=queue_id,
            processed=result["processed"],
            errors=result["errors"]
        )
        
        return result
        
    except Exception as e:
        logger.error("Error processing queue", queue_id=queue_id, error=str(e))
        return {"processed": 0, "errors": 1, "error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def process_all_queues():
    """Process all active command queues."""
    db = SessionLocal()
    try:
        # Get all active queues
        active_queues = db.query(CommandQueue).filter(
            CommandQueue.is_active == True
        ).all()
        
        if not active_queues:
            return {"message": "No active queues found"}
        
        # Create parallel tasks for each queue
        job = group(
            process_command_queue.s(str(queue.id)) for queue in active_queues
        )
        
        result = job.apply_async()
        
        # Wait for all tasks to complete
        results = result.get()
        
        total_processed = sum(r.get("processed", 0) for r in results)
        total_errors = sum(r.get("errors", 0) for r in results)
        
        logger.info(
            "All queues processed",
            queues_count=len(active_queues),
            total_processed=total_processed,
            total_errors=total_errors
        )
        
        return {
            "queues_processed": len(active_queues),
            "total_processed": total_processed,
            "total_errors": total_errors
        }
        
    except Exception as e:
        logger.error("Error processing all queues", error=str(e))
        return {"error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def retry_failed_commands():
    """Retry commands that can be retried."""
    db = SessionLocal()
    try:
        command_service = CommandService(db)
        retry_count = await command_service.retry_failed_commands()
        
        logger.info("Retried failed commands", retry_count=retry_count)
        
        return {"retried": retry_count}
        
    except Exception as e:
        logger.error("Error retrying failed commands", error=str(e))
        return {"error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def process_scheduled_commands():
    """Process commands scheduled for execution."""
    db = SessionLocal()
    try:
        command_service = CommandService(db)
        processed_count = await command_service.process_scheduled_commands()
        
        logger.info("Processed scheduled commands", processed_count=processed_count)
        
        return {"processed": processed_count}
        
    except Exception as e:
        logger.error("Error processing scheduled commands", error=str(e))
        return {"error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def cleanup_expired_commands():
    """Clean up expired commands."""
    db = SessionLocal()
    try:
        now = datetime.utcnow()
        
        # Find expired commands that are not yet cancelled
        expired_commands = db.query(Command).filter(
            Command.expires_at < now,
            Command.status.in_([
                CommandStatus.PENDING,
                CommandStatus.QUEUED,
                CommandStatus.SENT
            ])
        ).all()
        
        cleanup_count = 0
        for command in expired_commands:
            command.status = CommandStatus.CANCELLED
            command.error_message = "Command expired"
            cleanup_count += 1
        
        if cleanup_count > 0:
            db.commit()
        
        logger.info("Cleaned up expired commands", cleanup_count=cleanup_count)
        
        return {"cleaned_up": cleanup_count}
        
    except Exception as e:
        logger.error("Error cleaning up expired commands", error=str(e))
        return {"error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def bulk_send_commands(command_ids: List[str]):
    """Send multiple commands in bulk."""
    db = SessionLocal()
    try:
        # Get commands and their devices
        commands_with_devices = []
        
        for command_id in command_ids:
            command = db.query(Command).filter(Command.id == UUID(command_id)).first()
            if command and command.is_ready_to_send:
                device = command.device
                if device:
                    commands_with_devices.append((device, command))
        
        if not commands_with_devices:
            return {"sent": 0, "errors": len(command_ids)}
        
        # Send via APNs in bulk
        results = await apns_service.send_bulk_commands(commands_with_devices)
        
        # Update command statuses
        sent_count = 0
        error_count = 0
        
        for device, command in commands_with_devices:
            command_id_str = str(command.id)
            success = results.get(command_id_str, False)
            
            if success:
                command.mark_as_sent()
                sent_count += 1
            else:
                command.mark_as_failed("Bulk APNs send failed")
                error_count += 1
        
        db.commit()
        
        logger.info(
            "Bulk command send completed",
            total_commands=len(command_ids),
            sent=sent_count,
            errors=error_count
        )
        
        return {"sent": sent_count, "errors": error_count}
        
    except Exception as e:
        logger.error("Error in bulk command send", error=str(e))
        return {"error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def handle_command_timeout(command_id: str):
    """Handle command timeout."""
    db = SessionLocal()
    try:
        command = db.query(Command).filter(Command.id == UUID(command_id)).first()
        
        if not command:
            return {"error": "Command not found"}
        
        # Check if command is still in progress
        if command.status in [CommandStatus.SENT, CommandStatus.ACKNOWLEDGED, CommandStatus.RUNNING]:
            command.status = CommandStatus.TIMEOUT
            command.error_message = "Command timed out"
            db.commit()
            
            logger.warning("Command timed out", command_id=command_id)
            
            return {"timeout": True, "command_id": command_id}
        
        return {"timeout": False, "status": command.status.value}
        
    except Exception as e:
        logger.error("Error handling command timeout", command_id=command_id, error=str(e))
        return {"error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def process_command_batch(queue_id: str, batch_size: int = 50):
    """Process a batch of commands from a specific queue."""
    db = SessionLocal()
    try:
        queue_service = QueueService(db)
        commands = await queue_service.get_next_commands_for_queue(
            UUID(queue_id), 
            limit=batch_size
        )
        
        if not commands:
            return {"processed": 0, "message": "No commands to process"}
        
        # Group commands for bulk sending
        command_ids = [str(cmd.id) for cmd in commands]
        
        # Send commands in bulk
        bulk_result = bulk_send_commands.delay(command_ids)
        result = bulk_result.get()
        
        return result
        
    except Exception as e:
        logger.error(
            "Error processing command batch",
            queue_id=queue_id,
            batch_size=batch_size,
            error=str(e)
        )
        return {"error": str(e)}
    
    finally:
        db.close()


@celery_app.task
def generate_command_report(start_date: str, end_date: str):
    """Generate command execution report for date range."""
    db = SessionLocal()
    try:
        start_dt = datetime.fromisoformat(start_date)
        end_dt = datetime.fromisoformat(end_date)
        
        # Get command statistics
        total_commands = db.query(Command).filter(
            Command.created_at >= start_dt,
            Command.created_at <= end_dt
        ).count()
        
        # Group by status
        status_stats = {}
        for status in CommandStatus:
            count = db.query(Command).filter(
                Command.created_at >= start_dt,
                Command.created_at <= end_dt,
                Command.status == status
            ).count()
            status_stats[status.value] = count
        
        # Group by command type
        type_stats = db.query(
            Command.command_type,
            db.func.count(Command.id).label('count')
        ).filter(
            Command.created_at >= start_dt,
            Command.created_at <= end_dt
        ).group_by(Command.command_type).all()
        
        type_stats_dict = {cmd_type: count for cmd_type, count in type_stats}
        
        # Calculate success rate
        completed = status_stats.get("completed", 0)
        failed = status_stats.get("failed", 0)
        total_finished = completed + failed
        success_rate = (completed / total_finished * 100) if total_finished > 0 else 0
        
        report = {
            "period": {
                "start": start_date,
                "end": end_date
            },
            "total_commands": total_commands,
            "by_status": status_stats,
            "by_type": type_stats_dict,
            "success_rate": success_rate
        }
        
        logger.info(
            "Command report generated",
            period=f"{start_date} to {end_date}",
            total_commands=total_commands
        )
        
        return report
        
    except Exception as e:
        logger.error("Error generating command report", error=str(e))
        return {"error": str(e)}
    
    finally:
        db.close()