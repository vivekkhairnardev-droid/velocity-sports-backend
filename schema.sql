-- Create activities table in Supabase SQL Editor
CREATE TABLE IF NOT EXISTS activities (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  title TEXT NOT NULL,
  date TIMESTAMPTZ NOT NULL,
  duration_seconds INTEGER NOT NULL,
  distance_km DOUBLE PRECISION NOT NULL,
  calories INTEGER NOT NULL,
  avg_pace TEXT NOT NULL,
  avg_heart_rate INTEGER NOT NULL,
  max_speed DOUBLE PRECISION NOT NULL,
  gps_points JSONB NOT NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  synced_at TIMESTAMPTZ DEFAULT NOW()
);

-- Enable RLS (Row Level Security) - optional but recommended
ALTER TABLE activities ENABLE ROW LEVEL SECURITY;

-- Allow anonymous select/insert/update/delete for simple single-user dev mode
CREATE POLICY "Allow anon read access" ON activities FOR SELECT USING (true);
CREATE POLICY "Allow anon insert access" ON activities FOR INSERT WITH CHECK (true);
CREATE POLICY "Allow anon update access" ON activities FOR UPDATE USING (true);
CREATE POLICY "Allow anon delete access" ON activities FOR DELETE USING (true);
