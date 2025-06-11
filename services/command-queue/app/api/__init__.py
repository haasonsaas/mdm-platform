from .devices import router as devices_router
from .commands import router as commands_router
from .queues import router as queues_router
from .webhooks import router as webhooks_router
from .monitoring import router as monitoring_router

__all__ = [
    "devices_router",
    "commands_router", 
    "queues_router",
    "webhooks_router",
    "monitoring_router"
]