#!/usr/bin/env python3
"""
Simple test script to verify the Device Command Queue API is working.
Run this after starting the API server to test basic functionality.
"""

import asyncio
import httpx
import json
from datetime import datetime, timedelta


BASE_URL = "http://localhost:8000"
API_V1 = f"{BASE_URL}/api/v1"


async def test_health_check():
    """Test health check endpoint."""
    print("Testing health check...")
    
    async with httpx.AsyncClient() as client:
        response = await client.get(f"{BASE_URL}/health")
        
        if response.status_code == 200:
            data = response.json()
            print(f"✅ Health check passed: {data['status']}")
            print(f"   Services: {data['services']}")
        else:
            print(f"❌ Health check failed: {response.status_code}")
            print(f"   Response: {response.text}")


async def test_device_registration():
    """Test device registration."""
    print("\nTesting device registration...")
    
    device_data = {
        "device_id": "test-device-123",
        "device_name": "Test iPhone",
        "platform": "ios",
        "os_version": "17.0",
        "model": "iPhone 15 Pro",
        "push_token": "fake-push-token-for-testing",
        "capabilities": {
            "supported_commands": [
                "device_information",
                "device_lock",
                "install_app",
                "remove_app"
            ]
        }
    }
    
    async with httpx.AsyncClient() as client:
        response = await client.post(f"{API_V1}/devices/register", json=device_data)
        
        if response.status_code == 200:
            device = response.json()
            print(f"✅ Device registered successfully")
            print(f"   Device ID: {device['id']}")
            print(f"   Platform: {device['platform']}")
            return device['id']
        else:
            print(f"❌ Device registration failed: {response.status_code}")
            print(f"   Response: {response.text}")
            return None


async def test_queue_creation():
    """Test queue creation."""
    print("\nTesting queue creation...")
    
    queue_data = {
        "name": "test-queue",
        "description": "Test queue for API testing",
        "max_concurrent_commands": 10,
        "batch_size": 25,
        "device_filters": {
            "platforms": ["ios"],
            "enrolled_only": True
        }
    }
    
    async with httpx.AsyncClient() as client:
        response = await client.post(f"{API_V1}/queues/", json=queue_data)
        
        if response.status_code == 200:
            queue = response.json()
            print(f"✅ Queue created successfully")
            print(f"   Queue ID: {queue['id']}")
            print(f"   Queue name: {queue['name']}")
            return queue['id']
        else:
            print(f"❌ Queue creation failed: {response.status_code}")
            print(f"   Response: {response.text}")
            return None


async def test_command_creation(device_id):
    """Test command creation."""
    if not device_id:
        print("\nSkipping command creation (no device ID)")
        return None
    
    print("\nTesting command creation...")
    
    command_data = {
        "device_id": device_id,
        "command_type": "device_information",
        "title": "Get Device Information",
        "description": "Retrieve current device information",
        "priority": "normal",
        "command_data": {
            "queries": ["DeviceName", "OSVersion", "ProductName"]
        }
    }
    
    async with httpx.AsyncClient() as client:
        response = await client.post(f"{API_V1}/commands/", json=command_data)
        
        if response.status_code == 200:
            command = response.json()
            print(f"✅ Command created successfully")
            print(f"   Command ID: {command['id']}")
            print(f"   Status: {command['status']}")
            return command['id']
        else:
            print(f"❌ Command creation failed: {response.status_code}")
            print(f"   Response: {response.text}")
            return None


async def test_add_device_to_queue(queue_id, device_id):
    """Test adding device to queue."""
    if not queue_id or not device_id:
        print("\nSkipping device-to-queue assignment (missing IDs)")
        return
    
    print("\nTesting device-to-queue assignment...")
    
    membership_data = {
        "device_id": device_id,
        "priority": 5
    }
    
    async with httpx.AsyncClient() as client:
        response = await client.post(
            f"{API_V1}/queues/{queue_id}/devices",
            json=membership_data
        )
        
        if response.status_code == 200:
            membership = response.json()
            print(f"✅ Device added to queue successfully")
            print(f"   Membership ID: {membership['id']}")
        else:
            print(f"❌ Failed to add device to queue: {response.status_code}")
            print(f"   Response: {response.text}")


async def test_list_endpoints():
    """Test various list endpoints."""
    print("\nTesting list endpoints...")
    
    endpoints = [
        ("devices", f"{API_V1}/devices/"),
        ("commands", f"{API_V1}/commands/"),
        ("queues", f"{API_V1}/queues/"),
    ]
    
    async with httpx.AsyncClient() as client:
        for name, url in endpoints:
            response = await client.get(url)
            
            if response.status_code == 200:
                data = response.json()
                count = len(data.get(name, []))
                print(f"✅ Listed {name}: {count} items")
            else:
                print(f"❌ Failed to list {name}: {response.status_code}")


async def test_stats_endpoints():
    """Test statistics endpoints."""
    print("\nTesting statistics endpoints...")
    
    endpoints = [
        ("device stats", f"{API_V1}/devices/stats/overview"),
        ("command stats", f"{API_V1}/commands/stats/overview"),
        ("queue stats", f"{API_V1}/queues/stats/overview"),
    ]
    
    async with httpx.AsyncClient() as client:
        for name, url in endpoints:
            response = await client.get(url)
            
            if response.status_code == 200:
                data = response.json()
                print(f"✅ Retrieved {name}")
                # Print a few key metrics
                if "total_devices" in data:
                    print(f"   Total devices: {data['total_devices']}")
                if "total_commands" in data:
                    print(f"   Total commands: {data['total_commands']}")
                if "total_queues" in data:
                    print(f"   Total queues: {data['total_queues']}")
            else:
                print(f"❌ Failed to get {name}: {response.status_code}")


async def test_monitoring_endpoints():
    """Test monitoring endpoints."""
    print("\nTesting monitoring endpoints...")
    
    endpoints = [
        ("latest metrics", f"{API_V1}/monitoring/metrics/latest"),
        ("health status", f"{API_V1}/monitoring/health"),
        ("dashboard summary", f"{API_V1}/monitoring/dashboard/summary"),
    ]
    
    async with httpx.AsyncClient() as client:
        for name, url in endpoints:
            response = await client.get(url)
            
            if response.status_code == 200:
                print(f"✅ Retrieved {name}")
            else:
                # Some monitoring endpoints might not have data yet
                print(f"⚠️  {name} returned {response.status_code} (might be normal if no data yet)")


async def main():
    """Run all API tests."""
    print("🚀 Starting Device Command Queue API Tests")
    print("=" * 50)
    
    try:
        # Basic health check
        await test_health_check()
        
        # Test device registration
        device_id = await test_device_registration()
        
        # Test queue creation
        queue_id = await test_queue_creation()
        
        # Test command creation
        command_id = await test_command_creation(device_id)
        
        # Test adding device to queue
        await test_add_device_to_queue(queue_id, device_id)
        
        # Test list endpoints
        await test_list_endpoints()
        
        # Test statistics
        await test_stats_endpoints()
        
        # Test monitoring
        await test_monitoring_endpoints()
        
        print("\n" + "=" * 50)
        print("🎉 API testing completed!")
        print("\nNext steps:")
        print("1. Check the API documentation at http://localhost:8000/docs")
        print("2. Set up APNs configuration for real push notifications")
        print("3. Start Celery workers for background processing:")
        print("   celery -A app.tasks.celery_app worker --loglevel=info")
        print("4. Start Celery beat for scheduled tasks:")
        print("   celery -A app.tasks.celery_app beat --loglevel=info")
        
    except Exception as e:
        print(f"\n❌ Test suite failed with error: {e}")
        print("Make sure the API server is running at http://localhost:8000")


if __name__ == "__main__":
    asyncio.run(main())