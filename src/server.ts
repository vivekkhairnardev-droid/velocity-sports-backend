import express, { Request, Response } from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { neon } from '@neondatabase/serverless';

// Load environment variables
dotenv.config();

const app = express();
const PORT = process.env.PORT || 3001;

// ─── Interfaces ──────────────────────────────────────────────────────────────

interface GPSPoint {
  latitude: number;
  longitude: number;
  altitude: number | null;
  timestamp: number;
  speed: number | null;
  accuracy: number | null;
}

interface Activity {
  id: string;
  type: 'run' | 'cycle';
  title: string;
  date: string;
  durationSeconds: number;
  distanceKm: number;
  calories: number;
  avgPace: string;
  avgHeartRate: number;
  maxSpeed: number;
  gpsPoints: GPSPoint[];
  synced?: boolean;
  syncedAt?: string;
}

// ─── Neon Client & Setup ──────────────────────────────────────────────────────

const databaseUrl = process.env.DATABASE_URL;
let sql: any = null;

if (databaseUrl && databaseUrl !== 'your-database-url') {
  try {
    sql = neon(databaseUrl);
    console.log('🔌 Neon client initialized successfully.');
  } catch (err: any) {
    console.error('⚠️ Failed to initialize Neon client:', err.message);
  }
} else {
  console.log('ℹ️ DATABASE_URL not configured. Using local file-based storage fallback.');
}

// ─── Local File Fallback Setup ────────────────────────────────────────────────

const DATA_DIR = path.join(__dirname, '../data');
const DATA_FILE = path.join(DATA_DIR, 'activities.json');

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Initialize data file if it doesn't exist
if (!fs.existsSync(DATA_FILE)) {
  fs.writeFileSync(DATA_FILE, JSON.stringify({ activities: [] }, null, 2));
}

// ─── Data Access Helpers ──────────────────────────────────────────────────────

function readLocalActivities(): Activity[] {
  try {
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const data = JSON.parse(raw);
    return data.activities || [];
  } catch (e: any) {
    console.error('Error reading local activities:', e.message);
    return [];
  }
}

function writeLocalActivities(activities: Activity[]): void {
  fs.writeFileSync(DATA_FILE, JSON.stringify({ activities }, null, 2));
}

// Map database row to app model
function mapDbToActivity(row: any): Activity {
  return {
    id: row.id,
    type: row.type as 'run' | 'cycle',
    title: row.title,
    date: row.date,
    durationSeconds: row.duration_seconds,
    distanceKm: Number(row.distance_km),
    calories: row.calories,
    avgPace: row.avg_pace,
    avgHeartRate: row.avg_heart_rate,
    maxSpeed: Number(row.max_speed),
    gpsPoints: typeof row.gps_points === 'string' ? JSON.parse(row.gps_points) : row.gps_points,
    synced: true,
  };
}

async function getActivities(): Promise<Activity[]> {
  if (sql) {
    try {
      const rows = await sql`
        SELECT * FROM activities
        ORDER BY date DESC
      `;
      return rows.map((row: any) => mapDbToActivity(row));
    } catch (err: any) {
      console.error('Neon query failed, falling back to local storage:', err.message);
      return readLocalActivities();
    }
  }
  return readLocalActivities();
}

async function saveActivityToDb(activity: Activity): Promise<void> {
  if (sql) {
    try {
      await sql`
        INSERT INTO activities (
          id, type, title, date, duration_seconds, distance_km, calories, avg_pace, avg_heart_rate, max_speed, gps_points
        ) VALUES (
          ${activity.id}, ${activity.type}, ${activity.title}, ${activity.date}, ${activity.durationSeconds}, ${activity.distanceKm}, ${activity.calories}, ${activity.avgPace}, ${activity.avgHeartRate}, ${activity.maxSpeed}, ${JSON.stringify(activity.gpsPoints)}
        )
        ON CONFLICT (id) DO UPDATE SET
          type = EXCLUDED.type,
          title = EXCLUDED.title,
          date = EXCLUDED.date,
          duration_seconds = EXCLUDED.duration_seconds,
          distance_km = EXCLUDED.distance_km,
          calories = EXCLUDED.calories,
          avg_pace = EXCLUDED.avg_pace,
          avg_heart_rate = EXCLUDED.avg_heart_rate,
          max_speed = EXCLUDED.max_speed,
          gps_points = EXCLUDED.gps_points
      `;
      return;
    } catch (err: any) {
      console.error('Neon save failed, writing locally instead:', err.message);
    }
  }
  
  // Local write fallback
  const local = readLocalActivities();
  const index = local.findIndex(a => a.id === activity.id);
  if (index >= 0) {
    local[index] = { ...activity, synced: true, syncedAt: new Date().toISOString() };
  } else {
    local.push({ ...activity, synced: true, syncedAt: new Date().toISOString() });
  }
  writeLocalActivities(local);
}

// ─── Middleware ──────────────────────────────────────────────────────────────

app.use(cors());
app.use(express.json({ limit: '50mb' }));

// Request logger
app.use((req, res, next) => {
  const timestamp = new Date().toISOString();
  console.log(`[${timestamp}] ${req.method} ${req.path}`);
  next();
});

// ─── Routes ───────────────────────────────────────────────────────────────────

// Health check
app.get('/api/health', async (req: Request, res: Response) => {
  const all = await getActivities();
  res.json({
    status: 'ok',
    uptime: process.uptime(),
    timestamp: new Date().toISOString(),
    databaseConnected: sql !== null,
    activitiesCount: all.length,
  });
});

// Get all activities
app.get('/api/activities', async (req: Request, res: Response) => {
  const activities = await getActivities();
  
  const { type, limit, offset } = req.query;
  let filtered = [...activities];

  if (type && (type === 'run' || type === 'cycle')) {
    filtered = filtered.filter(a => a.type === type);
  }

  // Sort by date, newest first
  filtered.sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime());

  const startIdx = parseInt(offset as string) || 0;
  const count = parseInt(limit as string) || filtered.length;
  const paged = filtered.slice(startIdx, startIdx + count);

  res.json({
    activities: paged,
    total: filtered.length,
    offset: startIdx,
    limit: count,
  });
});

// Get a single activity by ID
app.get('/api/activities/:id', async (req: Request, res: Response) => {
  const activities = await getActivities();
  const activity = activities.find(a => a.id === req.params.id);
  
  if (!activity) {
    return res.status(404).json({ error: 'Activity not found' });
  }

  res.json({ activity });
});

// Sync activities (bulk upsert from mobile app)
app.post('/api/activities/sync', async (req: Request, res: Response) => {
  const { activities: incoming } = req.body as { activities: Activity[] };

  if (!Array.isArray(incoming)) {
    return res.status(400).json({ error: 'activities must be an array' });
  }

  let syncedCount = 0;
  
  if (sql) {
    try {
      await Promise.all(incoming.map(async (activity) => {
        await sql`
          INSERT INTO activities (
            id, type, title, date, duration_seconds, distance_km, calories, avg_pace, avg_heart_rate, max_speed, gps_points
          ) VALUES (
            ${activity.id}, ${activity.type}, ${activity.title}, ${activity.date}, ${activity.durationSeconds}, ${activity.distanceKm}, ${activity.calories}, ${activity.avgPace}, ${activity.avgHeartRate}, ${activity.maxSpeed}, ${JSON.stringify(activity.gpsPoints)}
          )
          ON CONFLICT (id) DO UPDATE SET
            type = EXCLUDED.type,
            title = EXCLUDED.title,
            date = EXCLUDED.date,
            duration_seconds = EXCLUDED.duration_seconds,
            distance_km = EXCLUDED.distance_km,
            calories = EXCLUDED.calories,
            avg_pace = EXCLUDED.avg_pace,
            avg_heart_rate = EXCLUDED.avg_heart_rate,
            max_speed = EXCLUDED.max_speed,
            gps_points = EXCLUDED.gps_points
        `;
      }));
      syncedCount = incoming.length;
      console.log(`  ⚡ Bulk synced ${incoming.length} activities to Neon DB.`);
    } catch (err: any) {
      console.error('Neon bulk sync failed, falling back to local serialization:', err.message);
    }
  }

  // Fallback to local if not done via Neon
  if (syncedCount === 0) {
    const existing = readLocalActivities();
    const existingIds = new Set(existing.map(a => a.id));

    for (const activity of incoming) {
      if (!existingIds.has(activity.id)) {
        existing.push({
          ...activity,
          synced: true,
          syncedAt: new Date().toISOString(),
        });
        syncedCount++;
        console.log(`  ✅ Synced locally: "${activity.title}" (${activity.distanceKm?.toFixed(2)} km, ${activity.type})`);
      }
    }
    writeLocalActivities(existing);
  }

  const all = await getActivities();

  res.json({
    success: true,
    syncedCount,
    totalActivities: all.length,
  });
});

// Delete an activity
app.delete('/api/activities/:id', async (req: Request, res: Response) => {
  const id = req.params.id;

  if (sql) {
    try {
      await sql`
        DELETE FROM activities
        WHERE id = ${id}
      `;
      return res.json({ success: true });
    } catch (err: any) {
      console.error('Neon delete failed, trying locally:', err.message);
    }
  }

  const activities = readLocalActivities();
  const filtered = activities.filter(a => a.id !== id);
  
  if (filtered.length === activities.length) {
    return res.status(404).json({ error: 'Activity not found' });
  }

  writeLocalActivities(filtered);
  res.json({ success: true, remaining: filtered.length });
});

// Get aggregated stats
app.get('/api/stats', async (req: Request, res: Response) => {
  const activities = await getActivities();

  const totalDistanceKm = activities.reduce((sum, a) => sum + (a.distanceKm || 0), 0);
  const totalDurationSec = activities.reduce((sum, a) => sum + (a.durationSeconds || 0), 0);
  const totalCalories = activities.reduce((sum, a) => sum + (a.calories || 0), 0);

  // Calculate personal bests
  const runs = activities.filter(a => a.type === 'run');
  const cycles = activities.filter(a => a.type === 'cycle');

  // Fastest 5K (run activities with distance >= 5km)
  let fastest5k = null;
  const fiveKRuns = runs.filter(a => a.distanceKm >= 5);
  if (fiveKRuns.length > 0) {
    const best = fiveKRuns.reduce((best: any, a) => {
      const estimated5kTime = (5 / a.distanceKm) * a.durationSeconds;
      if (!best || estimated5kTime < best.time) {
        return { time: estimated5kTime, date: a.date };
      }
      return best;
    }, null);
    if (best) {
      const mins = Math.floor(best.time / 60);
      const secs = Math.floor(best.time % 60);
      fastest5k = { time: `${mins}:${secs.toString().padStart(2, '0')}`, date: best.date };
    }
  }

  // Fastest 10K
  let fastest10k = null;
  const tenKRuns = runs.filter(a => a.distanceKm >= 10);
  if (tenKRuns.length > 0) {
    const best = tenKRuns.reduce((best: any, a) => {
      const estimated10kTime = (10 / a.distanceKm) * a.durationSeconds;
      if (!best || estimated10kTime < best.time) {
        return { time: estimated10kTime, date: a.date };
      }
      return best;
    }, null);
    if (best) {
      const mins = Math.floor(best.time / 60);
      const secs = Math.floor(best.time % 60);
      fastest10k = { time: `${mins}:${secs.toString().padStart(2, '0')}`, date: best.date };
    }
  }

  // Longest run
  const longestRun = runs.length > 0
    ? runs.reduce((best: any, a) => !best || a.distanceKm > best.distance ? { distance: a.distanceKm, date: a.date } : best, null)
    : null;

  // Longest cycle
  const longestCycle = cycles.length > 0
    ? cycles.reduce((best: any, a) => !best || a.distanceKm > best.distance ? { distance: a.distanceKm, date: a.date } : best, null)
    : null;

  res.json({
    totalActivities: activities.length,
    totalDistanceKm: Math.round(totalDistanceKm * 100) / 100,
    totalDurationSec,
    totalCalories,
    runCount: runs.length,
    cycleCount: cycles.length,
    personalBests: {
      fastest5k,
      fastest10k,
      longestRun,
      longestCycle,
    },
  });
});

// Weekly stats for the chart
app.get('/api/stats/weekly', async (req: Request, res: Response) => {
  const activities = await getActivities();

  const now = new Date();
  const dayOfWeek = now.getDay(); // 0=Sun
  const mondayOffset = dayOfWeek === 0 ? 6 : dayOfWeek - 1;
  const monday = new Date(now);
  monday.setDate(now.getDate() - mondayOffset);
  monday.setHours(0, 0, 0, 0);

  const weekActivities = activities.filter(a => new Date(a.date) >= monday);

  const dailyData = [
    { day: 'Mon', run: 0, cycle: 0 },
    { day: 'Tue', run: 0, cycle: 0 },
    { day: 'Wed', run: 0, cycle: 0 },
    { day: 'Thu', run: 0, cycle: 0 },
    { day: 'Fri', run: 0, cycle: 0 },
    { day: 'Sat', run: 0, cycle: 0 },
    { day: 'Sun', run: 0, cycle: 0 },
  ];

  for (const a of weekActivities) {
    const date = new Date(a.date);
    const dow = date.getDay();
    const idx = dow === 0 ? 6 : dow - 1;
    if (a.type === 'run') {
      dailyData[idx].run += a.distanceKm || 0;
    } else {
      dailyData[idx].cycle += a.distanceKm || 0;
    }
  }

  const totalRunDist = weekActivities.filter(a => a.type === 'run').reduce((s, a) => s + (a.distanceKm || 0), 0);
  const totalCycleDist = weekActivities.filter(a => a.type === 'cycle').reduce((s, a) => s + (a.distanceKm || 0), 0);
  const totalCalories = weekActivities.reduce((s, a) => s + (a.calories || 0), 0);
  const totalDurationSec = weekActivities.reduce((s, a) => s + (a.durationSeconds || 0), 0);

  res.json({
    dailyData,
    totalRunDist: Math.round(totalRunDist * 100) / 100,
    totalCycleDist: Math.round(totalCycleDist * 100) / 100,
    totalCalories,
    totalDurationSec,
    activityCount: weekActivities.length,
  });
});

// Start Server
app.listen(PORT, async () => {
  // Auto table check
  if (sql) {
    try {
      await sql`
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
          gps_points JSONB NOT NULL
        )
      `;
      console.log('  ✅ Neon database table checks passed.');
    } catch (e: any) {
      console.error('  ⚠️ Neon database table check failed:', e.message);
    }
  }

  const activities = await getActivities();
  console.log('');
  console.log('  ⚡ VELOCITY Backend Server (TypeScript + Neon DB)');
  console.log('  ─────────────────────────────────');
  console.log(`  🚀 Running on http://localhost:${PORT}`);
  console.log(`  📊 ${activities.length} activities in database`);
  console.log(`  🔗 Database: ${sql ? 'Neon Serverless PG' : `Local file: ${DATA_FILE}`}`);
  console.log('  ─────────────────────────────────');
  console.log('');
  console.log('  Endpoints:');
  console.log(`    GET  /api/health           Health check`);
  console.log(`    GET  /api/activities        List all activities`);
  console.log(`    GET  /api/activities/:id    Get single activity`);
  console.log(`    POST /api/activities/sync   Sync from mobile app`);
  console.log(`    DEL  /api/activities/:id    Delete an activity`);
  console.log(`    GET  /api/stats             Aggregated stats`);
  console.log(`    GET  /api/stats/weekly      Weekly chart data`);
  console.log('');
});
