-- MDM System Database Schema
-- Designed for enterprise-scale deployments (10k+ devices per tenant)
-- PostgreSQL 14+ recommended

-- Enable required extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "btree_gist";

-- Create schemas for logical separation
CREATE SCHEMA IF NOT EXISTS mdm;
CREATE SCHEMA IF NOT EXISTS audit;
CREATE SCHEMA IF NOT EXISTS analytics;

-- Set default search path
SET search_path TO mdm, public;

-- =====================================================
-- TENANT AND ORGANIZATION MODELS
-- =====================================================

-- Organizations (top-level multi-tenant isolation)
CREATE TABLE mdm.organizations (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(255) NOT NULL,
    identifier VARCHAR(100) UNIQUE NOT NULL, -- External identifier
    settings JSONB DEFAULT '{}',
    features JSONB DEFAULT '{}', -- Feature flags
    subscription_tier VARCHAR(50) DEFAULT 'standard',
    max_devices INTEGER DEFAULT 1000,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    deleted_at TIMESTAMPTZ, -- Soft delete
    CONSTRAINT org_name_check CHECK (char_length(name) >= 2)
);

CREATE INDEX idx_organizations_identifier ON mdm.organizations(identifier);
CREATE INDEX idx_organizations_deleted_at ON mdm.organizations(deleted_at) WHERE deleted_at IS NULL;

-- Organization API Keys for authentication
CREATE TABLE mdm.organization_api_keys (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES mdm.organizations(id) ON DELETE CASCADE,
    key_hash VARCHAR(255) NOT NULL, -- Hashed API key
    name VARCHAR(100) NOT NULL,
    permissions JSONB DEFAULT '[]',
    last_used_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    revoked_at TIMESTAMPTZ,
    CONSTRAINT unique_org_key_name UNIQUE(organization_id, name)
);

CREATE INDEX idx_org_api_keys_org_id ON mdm.organization_api_keys(organization_id);
CREATE INDEX idx_org_api_keys_key_hash ON mdm.organization_api_keys(key_hash);

-- =====================================================
-- DEVICE MODELS
-- =====================================================

-- Device enrollment states
CREATE TYPE mdm.enrollment_status AS ENUM (
    'unenrolled',
    'pending',
    'enrolled',
    'managed',
    'supervised',
    'dep_enrolled',
    'quarantined',
    'wiped',
    'retired'
);

-- Device platforms
CREATE TYPE mdm.device_platform AS ENUM (
    'ios',
    'ipados',
    'macos',
    'tvos',
    'watchos',
    'android',
    'windows'
);

-- Main devices table
CREATE TABLE mdm.devices (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES mdm.organizations(id) ON DELETE CASCADE,
    udid VARCHAR(40) NOT NULL, -- Apple UDID or equivalent
    serial_number VARCHAR(50),
    imei VARCHAR(20),
    meid VARCHAR(20),
    platform mdm.device_platform NOT NULL,
    model VARCHAR(100),
    os_version VARCHAR(50),
    build_version VARCHAR(50),
    enrollment_status mdm.enrollment_status DEFAULT 'unenrolled',
    enrollment_date TIMESTAMPTZ,
    last_checkin TIMESTAMPTZ,
    push_token VARCHAR(255),
    push_magic VARCHAR(255),
    unlock_token BYTEA, -- Encrypted
    
    -- Device ownership
    ownership_type VARCHAR(20) CHECK (ownership_type IN ('corporate', 'byod', 'shared')),
    assigned_user_id UUID,
    assigned_date TIMESTAMPTZ,
    
    -- DEP/ABM information
    dep_profile_uuid UUID,
    dep_assigned_date TIMESTAMPTZ,
    dep_pushed_date TIMESTAMPTZ,
    
    -- Compliance and security
    compliant BOOLEAN DEFAULT true,
    compliance_violations JSONB DEFAULT '[]',
    jailbroken BOOLEAN DEFAULT false,
    encrypted BOOLEAN DEFAULT false,
    passcode_present BOOLEAN DEFAULT false,
    
    -- Additional metadata
    metadata JSONB DEFAULT '{}',
    tags TEXT[] DEFAULT '{}',
    
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    deleted_at TIMESTAMPTZ,
    
    CONSTRAINT unique_org_udid UNIQUE(organization_id, udid)
);

-- Indexes for devices table
CREATE INDEX idx_devices_org_id ON mdm.devices(organization_id);
CREATE INDEX idx_devices_udid ON mdm.devices(udid);
CREATE INDEX idx_devices_serial ON mdm.devices(serial_number);
CREATE INDEX idx_devices_enrollment_status ON mdm.devices(enrollment_status);
CREATE INDEX idx_devices_platform ON mdm.devices(platform);
CREATE INDEX idx_devices_last_checkin ON mdm.devices(last_checkin);
CREATE INDEX idx_devices_compliant ON mdm.devices(compliant) WHERE compliant = false;
CREATE INDEX idx_devices_tags ON mdm.devices USING GIN(tags);
CREATE INDEX idx_devices_metadata ON mdm.devices USING GIN(metadata);
CREATE INDEX idx_devices_deleted_at ON mdm.devices(deleted_at) WHERE deleted_at IS NULL;

-- Device inventory details (separate table for performance)
CREATE TABLE mdm.device_inventory (
    device_id UUID PRIMARY KEY REFERENCES mdm.devices(id) ON DELETE CASCADE,
    
    -- Hardware information
    device_name VARCHAR(255),
    capacity_mb BIGINT,
    available_space_mb BIGINT,
    battery_level DECIMAL(5,2),
    
    -- Network information
    wifi_mac VARCHAR(17),
    bluetooth_mac VARCHAR(17),
    carrier_network VARCHAR(100),
    phone_number VARCHAR(20),
    
    -- Software inventory
    installed_apps JSONB DEFAULT '[]',
    installed_profiles JSONB DEFAULT '[]',
    installed_certificates JSONB DEFAULT '[]',
    
    -- Location (if enabled)
    latitude DECIMAL(10,8),
    longitude DECIMAL(11,8),
    location_updated_at TIMESTAMPTZ,
    
    -- Full inventory data
    raw_inventory JSONB DEFAULT '{}',
    
    last_inventory_update TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_device_inventory_last_update ON mdm.device_inventory(last_inventory_update);

-- =====================================================
-- COMMAND AND RESPONSE STRUCTURES
-- =====================================================

-- Command types
CREATE TYPE mdm.command_type AS ENUM (
    'device_lock',
    'device_wipe',
    'clear_passcode',
    'install_profile',
    'remove_profile',
    'install_app',
    'remove_app',
    'device_info',
    'inventory_update',
    'restart',
    'shutdown',
    'enable_lost_mode',
    'disable_lost_mode',
    'play_sound',
    'custom'
);

-- Command status
CREATE TYPE mdm.command_status AS ENUM (
    'pending',
    'sent',
    'acknowledged',
    'processing',
    'completed',
    'failed',
    'expired',
    'cancelled'
);

-- Commands table (event sourcing approach)
CREATE TABLE mdm.commands (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES mdm.organizations(id) ON DELETE CASCADE,
    device_id UUID NOT NULL REFERENCES mdm.devices(id) ON DELETE CASCADE,
    command_type mdm.command_type NOT NULL,
    command_uuid VARCHAR(40) UNIQUE NOT NULL, -- MDM protocol UUID
    status mdm.command_status DEFAULT 'pending',
    
    -- Command payload
    request_type VARCHAR(100) NOT NULL, -- MDM protocol request type
    payload JSONB NOT NULL,
    
    -- Execution tracking
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    sent_at TIMESTAMPTZ,
    acknowledged_at TIMESTAMPTZ,
    completed_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ DEFAULT (CURRENT_TIMESTAMP + INTERVAL '7 days'),
    
    -- Response data
    response_status VARCHAR(50),
    response_payload JSONB,
    error_chain TEXT[],
    
    -- Metadata
    created_by UUID, -- User or system that created the command
    priority INTEGER DEFAULT 5 CHECK (priority BETWEEN 1 AND 10),
    retry_count INTEGER DEFAULT 0,
    max_retries INTEGER DEFAULT 3,
    
    CONSTRAINT valid_dates CHECK (
        (sent_at IS NULL OR sent_at >= created_at) AND
        (acknowledged_at IS NULL OR acknowledged_at >= sent_at) AND
        (completed_at IS NULL OR completed_at >= acknowledged_at)
    )
);

-- Indexes for commands table
CREATE INDEX idx_commands_org_id ON mdm.commands(organization_id);
CREATE INDEX idx_commands_device_id ON mdm.commands(device_id);
CREATE INDEX idx_commands_status ON mdm.commands(status);
CREATE INDEX idx_commands_type ON mdm.commands(command_type);
CREATE INDEX idx_commands_created_at ON mdm.commands(created_at DESC);
CREATE INDEX idx_commands_pending ON mdm.commands(device_id, status) WHERE status = 'pending';
CREATE INDEX idx_commands_expires_at ON mdm.commands(expires_at) WHERE status IN ('pending', 'sent');

-- Command queue for efficient processing
CREATE TABLE mdm.command_queue (
    device_id UUID NOT NULL REFERENCES mdm.devices(id) ON DELETE CASCADE,
    command_id UUID NOT NULL REFERENCES mdm.commands(id) ON DELETE CASCADE,
    priority INTEGER NOT NULL,
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (device_id, command_id)
);

CREATE INDEX idx_command_queue_priority ON mdm.command_queue(device_id, priority DESC, created_at);

-- =====================================================
-- PROFILES AND CONFIGURATIONS
-- =====================================================

CREATE TABLE mdm.configuration_profiles (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL REFERENCES mdm.organizations(id) ON DELETE CASCADE,
    name VARCHAR(255) NOT NULL,
    description TEXT,
    identifier VARCHAR(255) NOT NULL, -- Profile identifier
    uuid VARCHAR(40) UNIQUE NOT NULL,
    platform mdm.device_platform NOT NULL,
    
    -- Profile content
    payload_content JSONB NOT NULL,
    payload_type VARCHAR(100) NOT NULL,
    
    -- Versioning
    version INTEGER DEFAULT 1,
    is_current BOOLEAN DEFAULT true,
    parent_version_id UUID REFERENCES mdm.configuration_profiles(id),
    
    -- Deployment
    auto_deploy BOOLEAN DEFAULT false,
    removal_allowed BOOLEAN DEFAULT true,
    
    created_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    deleted_at TIMESTAMPTZ,
    
    CONSTRAINT unique_org_identifier_version UNIQUE(organization_id, identifier, version)
);

CREATE INDEX idx_config_profiles_org_id ON mdm.configuration_profiles(organization_id);
CREATE INDEX idx_config_profiles_platform ON mdm.configuration_profiles(platform);
CREATE INDEX idx_config_profiles_current ON mdm.configuration_profiles(is_current) WHERE is_current = true;

-- Profile assignments
CREATE TABLE mdm.profile_assignments (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    profile_id UUID NOT NULL REFERENCES mdm.configuration_profiles(id) ON DELETE CASCADE,
    device_id UUID NOT NULL REFERENCES mdm.devices(id) ON DELETE CASCADE,
    assigned_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    installed_at TIMESTAMPTZ,
    removed_at TIMESTAMPTZ,
    status VARCHAR(20) DEFAULT 'pending',
    CONSTRAINT unique_profile_device UNIQUE(profile_id, device_id)
);

CREATE INDEX idx_profile_assignments_device ON mdm.profile_assignments(device_id);
CREATE INDEX idx_profile_assignments_status ON mdm.profile_assignments(status);

-- =====================================================
-- AUDIT LOGGING
-- =====================================================

-- Audit log for all system events
CREATE TABLE audit.audit_logs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL,
    timestamp TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    
    -- Actor information
    actor_type VARCHAR(20) NOT NULL CHECK (actor_type IN ('user', 'system', 'device', 'api')),
    actor_id UUID,
    actor_details JSONB,
    
    -- Event information
    event_type VARCHAR(100) NOT NULL,
    event_category VARCHAR(50) NOT NULL,
    resource_type VARCHAR(50),
    resource_id UUID,
    
    -- Change tracking
    action VARCHAR(20) NOT NULL CHECK (action IN ('create', 'read', 'update', 'delete', 'execute')),
    changes JSONB, -- before/after values
    
    -- Context
    ip_address INET,
    user_agent TEXT,
    api_key_id UUID,
    
    -- Compliance
    compliance_relevant BOOLEAN DEFAULT false,
    data_classification VARCHAR(20) DEFAULT 'internal'
);

-- Partitioning by month for performance
CREATE INDEX idx_audit_logs_timestamp ON audit.audit_logs(timestamp DESC);
CREATE INDEX idx_audit_logs_org_id ON audit.audit_logs(organization_id, timestamp DESC);
CREATE INDEX idx_audit_logs_event_type ON audit.audit_logs(event_type);
CREATE INDEX idx_audit_logs_resource ON audit.audit_logs(resource_type, resource_id);
CREATE INDEX idx_audit_logs_compliance ON audit.audit_logs(compliance_relevant) WHERE compliance_relevant = true;

-- =====================================================
-- EVENT SOURCING FOR DEVICE STATE
-- =====================================================

CREATE TABLE mdm.device_events (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    device_id UUID NOT NULL REFERENCES mdm.devices(id) ON DELETE CASCADE,
    event_type VARCHAR(100) NOT NULL,
    event_data JSONB NOT NULL,
    event_timestamp TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    command_id UUID REFERENCES mdm.commands(id),
    sequence_number BIGSERIAL,
    CONSTRAINT unique_device_sequence UNIQUE(device_id, sequence_number)
);

CREATE INDEX idx_device_events_device_id ON mdm.device_events(device_id, event_timestamp DESC);
CREATE INDEX idx_device_events_type ON mdm.device_events(event_type);
CREATE INDEX idx_device_events_timestamp ON mdm.device_events(event_timestamp DESC);

-- =====================================================
-- ANALYTICS VIEWS AND TABLES
-- =====================================================

-- Materialized view for device statistics
CREATE MATERIALIZED VIEW analytics.device_statistics AS
SELECT 
    organization_id,
    platform,
    enrollment_status,
    COUNT(*) as device_count,
    COUNT(*) FILTER (WHERE compliant = true) as compliant_count,
    COUNT(*) FILTER (WHERE last_checkin > CURRENT_TIMESTAMP - INTERVAL '24 hours') as active_24h,
    COUNT(*) FILTER (WHERE last_checkin > CURRENT_TIMESTAMP - INTERVAL '7 days') as active_7d,
    AVG(EXTRACT(EPOCH FROM (CURRENT_TIMESTAMP - last_checkin))/3600)::DECIMAL(10,2) as avg_hours_since_checkin
FROM mdm.devices
WHERE deleted_at IS NULL
GROUP BY organization_id, platform, enrollment_status;

CREATE UNIQUE INDEX idx_device_statistics_unique ON analytics.device_statistics(organization_id, platform, enrollment_status);

-- Command performance metrics
CREATE TABLE analytics.command_metrics (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    organization_id UUID NOT NULL,
    date DATE NOT NULL,
    command_type mdm.command_type NOT NULL,
    total_commands INTEGER DEFAULT 0,
    successful_commands INTEGER DEFAULT 0,
    failed_commands INTEGER DEFAULT 0,
    avg_completion_seconds DECIMAL(10,2),
    p95_completion_seconds DECIMAL(10,2),
    p99_completion_seconds DECIMAL(10,2),
    CONSTRAINT unique_org_date_type UNIQUE(organization_id, date, command_type)
);

CREATE INDEX idx_command_metrics_org_date ON analytics.command_metrics(organization_id, date DESC);

-- =====================================================
-- HELPER FUNCTIONS
-- =====================================================

-- Function to update updated_at timestamp
CREATE OR REPLACE FUNCTION mdm.update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ language 'plpgsql';

-- Apply update trigger to relevant tables
CREATE TRIGGER update_organizations_updated_at BEFORE UPDATE ON mdm.organizations
    FOR EACH ROW EXECUTE FUNCTION mdm.update_updated_at_column();

CREATE TRIGGER update_devices_updated_at BEFORE UPDATE ON mdm.devices
    FOR EACH ROW EXECUTE FUNCTION mdm.update_updated_at_column();

CREATE TRIGGER update_config_profiles_updated_at BEFORE UPDATE ON mdm.configuration_profiles
    FOR EACH ROW EXECUTE FUNCTION mdm.update_updated_at_column();

-- Function to archive old commands
CREATE OR REPLACE FUNCTION mdm.archive_old_commands()
RETURNS INTEGER AS $$
DECLARE
    archived_count INTEGER;
BEGIN
    WITH archived AS (
        UPDATE mdm.commands
        SET status = 'expired'
        WHERE status IN ('pending', 'sent')
        AND expires_at < CURRENT_TIMESTAMP
        RETURNING 1
    )
    SELECT COUNT(*) INTO archived_count FROM archived;
    
    RETURN archived_count;
END;
$$ LANGUAGE plpgsql;

-- Function to refresh device statistics
CREATE OR REPLACE FUNCTION analytics.refresh_device_statistics()
RETURNS void AS $$
BEGIN
    REFRESH MATERIALIZED VIEW CONCURRENTLY analytics.device_statistics;
END;
$$ LANGUAGE plpgsql;

-- =====================================================
-- ROW LEVEL SECURITY
-- =====================================================

-- Enable RLS on main tables
ALTER TABLE mdm.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE mdm.commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE mdm.configuration_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit.audit_logs ENABLE ROW LEVEL SECURITY;

-- Example RLS policy (to be customized based on auth system)
CREATE POLICY org_isolation_devices ON mdm.devices
    FOR ALL
    USING (organization_id = current_setting('app.current_org_id')::UUID);

CREATE POLICY org_isolation_commands ON mdm.commands
    FOR ALL
    USING (organization_id = current_setting('app.current_org_id')::UUID);

-- =====================================================
-- MIGRATION SUPPORT
-- =====================================================

CREATE TABLE IF NOT EXISTS mdm.schema_migrations (
    version VARCHAR(255) PRIMARY KEY,
    applied_at TIMESTAMPTZ DEFAULT CURRENT_TIMESTAMP,
    checksum VARCHAR(64)
);

-- Insert initial migration
INSERT INTO mdm.schema_migrations (version, checksum)
VALUES ('001_initial_schema', md5(pg_read_file('mdm_database_schema.sql')::text))
ON CONFLICT DO NOTHING;