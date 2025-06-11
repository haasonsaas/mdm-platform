import redis.asyncio as redis
from typing import Optional
import json
import structlog

from .config import settings

logger = structlog.get_logger()


class RedisClient:
    """Redis client for caching and pub/sub operations."""
    
    def __init__(self):
        self.redis: Optional[redis.Redis] = None
    
    async def connect(self):
        """Connect to Redis."""
        try:
            self.redis = redis.from_url(settings.REDIS_URL, decode_responses=True)
            await self.redis.ping()
            logger.info("Connected to Redis")
        except Exception as e:
            logger.error("Failed to connect to Redis", error=str(e))
            raise
    
    async def disconnect(self):
        """Disconnect from Redis."""
        if self.redis:
            await self.redis.close()
            logger.info("Disconnected from Redis")
    
    async def set(self, key: str, value: any, ex: Optional[int] = None):
        """Set a key-value pair."""
        if not self.redis:
            await self.connect()
        
        if isinstance(value, (dict, list)):
            value = json.dumps(value)
        
        await self.redis.set(key, value, ex=ex)
    
    async def get(self, key: str) -> Optional[str]:
        """Get a value by key."""
        if not self.redis:
            await self.connect()
        
        return await self.redis.get(key)
    
    async def get_json(self, key: str) -> Optional[dict]:
        """Get a JSON value by key."""
        value = await self.get(key)
        if value:
            try:
                return json.loads(value)
            except json.JSONDecodeError:
                return None
        return None
    
    async def delete(self, key: str):
        """Delete a key."""
        if not self.redis:
            await self.connect()
        
        await self.redis.delete(key)
    
    async def exists(self, key: str) -> bool:
        """Check if a key exists."""
        if not self.redis:
            await self.connect()
        
        return bool(await self.redis.exists(key))
    
    async def publish(self, channel: str, message: dict):
        """Publish a message to a channel."""
        if not self.redis:
            await self.connect()
        
        await self.redis.publish(channel, json.dumps(message))
    
    async def subscribe(self, channel: str):
        """Subscribe to a channel."""
        if not self.redis:
            await self.connect()
        
        pubsub = self.redis.pubsub()
        await pubsub.subscribe(channel)
        return pubsub


# Global Redis client instance
redis_client = RedisClient()