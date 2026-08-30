-- ====================================================================
-- VELOCITY RUNNING APP DATABASE SCHEMA
-- Compatible with Neon PostgreSQL, Supabase, and standard PostgreSQL
-- ====================================================================

-- 1. Activities Table
CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,                  -- 'run' or 'cycle'
  title TEXT NOT NULL,                 -- Activity title (e.g., "Morning Run")
  date TIMESTAMPTZ NOT NULL,           -- Workout start timestamp
  duration_seconds INTEGER NOT NULL,  -- Duration in seconds
  distance_km DOUBLE PRECISION NOT NULL, -- Distance in kilometers
  calories INTEGER NOT NULL,           -- Calories burned
  avg_pace TEXT NOT NULL,              -- Average pace string (e.g., "5:30/km")
  avg_heart_rate INTEGER NOT NULL,     -- Average heart rate (BPM)
  max_speed DOUBLE PRECISION NOT NULL, -- Max speed (m/s or km/h)
  gps_points JSONB NOT NULL,           -- Array of GPS points [{latitude, longitude, speed, timestamp}]
  created_at TIMESTAMPTZ DEFAULT NOW(),
  synced_at TIMESTAMPTZ DEFAULT NOW()
);

-- Index for date queries (e.g., weekly charts and history lists)
CREATE INDEX IF NOT EXISTS idx_activities_date ON activities (date DESC);
CREATE INDEX IF NOT EXISTS idx_activities_type ON activities (type);

-- 2. OpenStreetMap Snapped Routes Cache Table
CREATE TABLE IF NOT EXISTS osm_routes (
  id SERIAL PRIMARY KEY,
  lat DOUBLE PRECISION NOT NULL,
  lng DOUBLE PRECISION NOT NULL,
  area_name TEXT NOT NULL,
  routes_json JSONB NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- 3. Territories Table (City Conquest & Zone Control)
CREATE TABLE IF NOT EXISTS territories (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  color TEXT NOT NULL,
  center_lat DOUBLE PRECISION NOT NULL,
  center_lng DOUBLE PRECISION NOT NULL,
  polygon_json JSONB NOT NULL,
  current_owner_id TEXT DEFAULT 'you',
  current_owner_name TEXT DEFAULT 'You',
  total_runs INTEGER DEFAULT 1,
  last_captured_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_territories_city ON territories (city);


-- ====================================================================
-- OPTIONAL: Supabase Row Level Security (RLS) & Policies
-- Safe to run in Supabase SQL Editor
-- ====================================================================

-- Enable RLS
ALTER TABLE activities ENABLE ROW LEVEL SECURITY;
ALTER TABLE osm_routes ENABLE ROW LEVEL SECURITY;

-- Anonymous public policies (for single-user / anon key access)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Allow anon read activities') THEN
        CREATE POLICY "Allow anon read activities" ON activities FOR SELECT USING (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Allow anon insert activities') THEN
        CREATE POLICY "Allow anon insert activities" ON activities FOR INSERT WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Allow anon update activities') THEN
        CREATE POLICY "Allow anon update activities" ON activities FOR UPDATE USING (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Allow anon delete activities') THEN
        CREATE POLICY "Allow anon delete activities" ON activities FOR DELETE USING (true);
    END IF;

    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Allow anon read osm_routes') THEN
        CREATE POLICY "Allow anon read osm_routes" ON osm_routes FOR SELECT USING (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'Allow anon insert osm_routes') THEN
        CREATE POLICY "Allow anon insert osm_routes" ON osm_routes FOR INSERT WITH CHECK (true);
    END IF;
END $$;
