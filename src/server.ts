import express, { Request, Response } from 'express';
import cors from 'cors';
import fs from 'fs';
import path from 'path';
import dotenv from 'dotenv';
import { neon, neonConfig } from '@neondatabase/serverless';
import axios from 'axios';
import https from 'https';
import { initAuthTables, createAuthRoutes, requireAuth, AuthenticatedRequest } from './auth';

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

interface CachedOsmRoute {
  lat: number;
  lng: number;
  areaName: string;
  routes: any[];
  createdAt: string;
}

// ─── Neon Client & Setup ──────────────────────────────────────────────────────

const databaseUrl = process.env.DATABASE_URL;
let sql: any = null;

if (databaseUrl && databaseUrl !== 'your-database-url') {
  try {
    const agent = new https.Agent({ family: 4 });
    neonConfig.fetchFunction = async (url: string, init?: any) => {
      const res = await axios({
        url,
        method: init?.method || 'POST',
        headers: init?.headers,
        data: init?.body,
        httpsAgent: agent,
        validateStatus: () => true,
      });
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        statusText: res.statusText,
        json: async () => res.data,
        text: async () => (typeof res.data === 'string' ? res.data : JSON.stringify(res.data)),
      } as any;
    };

    const cleanUrl = databaseUrl.replace('-pooler.', '.').split('?')[0];
    sql = neon(cleanUrl);
    console.log('🔌 Neon client initialized successfully over IPv4.');
  } catch (err: any) {
    console.error('⚠️ Failed to initialize Neon client:', err.message);
  }
} else {
  console.log('ℹ️ DATABASE_URL not configured. Using local file-based storage fallback.');
}

// ─── Local File Fallback Setup ────────────────────────────────────────────────

const DATA_DIR = path.join(__dirname, '../data');
const DATA_FILE = path.join(DATA_DIR, 'activities.json');
const OSM_ROUTES_FILE = path.join(DATA_DIR, 'osm_routes.json');

// Ensure data directory exists
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

// Initialize data file if it doesn't exist
if (!fs.existsSync(DATA_FILE)) {
  fs.writeFileSync(DATA_FILE, JSON.stringify({ activities: [] }, null, 2));
}

// Initialize OSM routes cache file if it doesn't exist
if (!fs.existsSync(OSM_ROUTES_FILE)) {
  fs.writeFileSync(OSM_ROUTES_FILE, JSON.stringify({ cachedRoutes: [] }, null, 2));
}

const TERRITORIES_FILE = path.join(DATA_DIR, 'territories.json');
if (!fs.existsSync(TERRITORIES_FILE)) {
  fs.writeFileSync(TERRITORIES_FILE, JSON.stringify({ territories: [] }, null, 2));
}

const ADMIN_DATA_FILE = path.join(DATA_DIR, 'admin_data.json');
if (!fs.existsSync(ADMIN_DATA_FILE)) {
  fs.writeFileSync(
    ADMIN_DATA_FILE,
    JSON.stringify(
      {
        landing_settings: {
          launch_days_left: 18,
          spots_claimed: 4231,
          total_spots: 5000,
          founding_price: 49,
          early_bird_price: 4,
          announcement_text:
            '🚀 Founding member pricing ends when we launch — reserve now, lock the rate forever',
        },
        reservations: [
          {
            id: 'res_1',
            name: 'Jordan Reed',
            email: 'jordan@example.com',
            plan_name: 'Founding Athlete',
            price: '$49',
            status: 'Confirmed',
            created_at: new Date().toISOString(),
          },
          {
            id: 'res_2',
            name: 'Marcus King',
            email: 'marcus@example.com',
            plan_name: 'Early Bird',
            price: '$4/mo',
            status: 'Confirmed',
            created_at: new Date(Date.now() - 86400000).toISOString(),
          },
        ],
        reviews: [
          {
            id: 'rev_1',
            author_name: 'Jordan R.',
            author_role: 'Beta tester · Marathoner',
            avatar_initials: 'JR',
            avatar_color: '#CCFF00',
            quote:
              'Reserved a founding spot the day it opened. The segment leaderboards alone are worth it.',
            rating: 5,
            is_published: true,
            created_at: new Date().toISOString(),
          },
          {
            id: 'rev_2',
            author_name: 'Marcus K.',
            author_role: 'Triathlete',
            avatar_initials: 'MK',
            avatar_color: '#4C8DFF',
            quote:
              'The live route heatmap and safety location sharing give my family total peace of mind.',
            rating: 5,
            is_published: true,
            created_at: new Date().toISOString(),
          },
          {
            id: 'rev_3',
            author_name: 'David A.',
            author_role: 'Trail Runner',
            avatar_initials: 'DA',
            avatar_color: '#F87171',
            quote:
              'Cleanest UI of any running app I have used. Fast, zero bloat, pure performance telemetry.',
            rating: 5,
            is_published: true,
            created_at: new Date().toISOString(),
          },
        ],
      },
      null,
      2
    )
  );
}

function readLocalAdminData() {
  try {
    const raw = fs.readFileSync(ADMIN_DATA_FILE, 'utf8');
    return JSON.parse(raw);
  } catch (e: any) {
    return { landing_settings: {}, reservations: [], reviews: [] };
  }
}

function writeLocalAdminData(data: any) {
  try {
    fs.writeFileSync(ADMIN_DATA_FILE, JSON.stringify(data, null, 2));
  } catch (e: any) {
    console.error('Error writing local admin data:', e.message);
  }
}

async function initAdminTables(sqlClient: any) {
  if (!sqlClient) return;
  try {
    console.log('🛠️  Checking/creating admin tables in Neon DB...');
    await sqlClient`
      CREATE TABLE IF NOT EXISTS landing_settings (
        key TEXT PRIMARY KEY,
        value JSONB NOT NULL,
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
    `;

    await sqlClient`
      CREATE TABLE IF NOT EXISTS waitlist_reservations (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        name TEXT,
        email TEXT NOT NULL,
        plan_name TEXT DEFAULT 'Waitlist',
        price TEXT DEFAULT '$0',
        status TEXT DEFAULT 'Confirmed',
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `;

    await sqlClient`
      CREATE UNIQUE INDEX IF NOT EXISTS waitlist_reservations_email_idx ON waitlist_reservations (LOWER(email));
    `;

    await sqlClient`
      CREATE TABLE IF NOT EXISTS reviews (
        id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
        author_name TEXT NOT NULL,
        author_role TEXT NOT NULL,
        avatar_initials TEXT NOT NULL,
        avatar_color TEXT DEFAULT '#CCFF00',
        quote TEXT NOT NULL,
        rating INTEGER DEFAULT 5,
        is_published BOOLEAN DEFAULT TRUE,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `;

    const settingsCheck = await sqlClient`SELECT COUNT(*) as count FROM landing_settings;`;
    if (parseInt(settingsCheck[0].count) === 0) {
      await sqlClient`
        INSERT INTO landing_settings (key, value) VALUES
        ('launch_days_left', '18'::jsonb),
        ('spots_claimed', '4231'::jsonb),
        ('total_spots', '5000'::jsonb),
        ('founding_price', '49'::jsonb),
        ('early_bird_price', '4'::jsonb),
        ('announcement_text', '"🚀 Founding member pricing ends when we launch — reserve now, lock the rate forever"'::jsonb)
      `;
      console.log('  ✅ Initialized default landing_settings in Neon DB.');
    }

    const reviewsCheck = await sqlClient`SELECT COUNT(*) as count FROM reviews;`;
    if (parseInt(reviewsCheck[0].count) === 0) {
      await sqlClient`
        INSERT INTO reviews (author_name, author_role, avatar_initials, avatar_color, quote, rating, is_published) VALUES
        ('Jordan R.', 'Beta tester · Marathoner', 'JR', '#CCFF00', 'Reserved a founding spot the day it opened. The segment leaderboards alone are worth it.', 5, true),
        ('Marcus K.', 'Triathlete', 'MK', '#4C8DFF', 'The live route heatmap and safety location sharing give my family total peace of mind.', 5, true),
        ('David A.', 'Trail Runner', 'DA', '#F87171', 'Cleanest UI of any running app I have used. Fast, zero bloat, pure performance telemetry.', 5, true)
      `;
      console.log('  ✅ Initialized default reviews in Neon DB.');
    }

    console.log('  ✅ Admin tables initialized successfully in Neon DB.');
  } catch (err: any) {
    console.error('⚠️  Admin tables init failed:', err.message);
  }
}

// ─── Territory Seed Data & Helpers ───────────────────────────────────────────

const DEFAULT_TERRITORIES = [
  {
    id: 't_malegaon_fort',
    name: 'Malegaon Fort Sector',
    city: 'Malegaon',
    color: '#CCFF00',
    center_lat: 20.5537,
    center_lng: 74.5312,
    polygon_json: [
      [20.557, 74.526],
      [20.558, 74.535],
      [20.550, 74.536],
      [20.549, 74.527],
    ],
    current_owner_id: 'user_you',
    current_owner_name: 'You',
    total_runs: 14,
    last_captured_at: new Date().toISOString(),
  },
  {
    id: 't_malegaon_college',
    name: 'College Road Circuit',
    city: 'Malegaon',
    color: '#00E5FF',
    center_lat: 20.5612,
    center_lng: 74.5385,
    polygon_json: [
      [20.565, 74.532],
      [20.566, 74.542],
      [20.557, 74.543],
      [20.556, 74.533],
    ],
    current_owner_id: 'user_rohan',
    current_owner_name: 'Rohan_M',
    total_runs: 9,
    last_captured_at: new Date(Date.now() - 3600000 * 5).toISOString(),
  },
  {
    id: 't_malegaon_girna',
    name: 'Girna Riverfront Trail',
    city: 'Malegaon',
    color: '#A78BFA',
    center_lat: 20.5480,
    center_lng: 74.5240,
    polygon_json: [
      [20.552, 74.518],
      [20.551, 74.529],
      [20.544, 74.528],
      [20.543, 74.519],
    ],
    current_owner_id: 'user_priya',
    current_owner_name: 'Priya_Runner',
    total_runs: 7,
    last_captured_at: new Date(Date.now() - 3600000 * 12).toISOString(),
  },
  {
    id: 't_malegaon_camp',
    name: 'Camp Ridge Loop',
    city: 'Malegaon',
    color: '#FF5722',
    center_lat: 20.5680,
    center_lng: 74.5200,
    polygon_json: [
      [20.572, 74.515],
      [20.573, 74.525],
      [20.564, 74.526],
      [20.563, 74.516],
    ],
    current_owner_id: 'user_karan',
    current_owner_name: 'Karan_Speed',
    total_runs: 5,
    last_captured_at: new Date(Date.now() - 3600000 * 24).toISOString(),
  },
  {
    id: 't_mumbai_marine',
    name: 'Marine Drive Bay',
    city: 'Mumbai',
    color: '#CCFF00',
    center_lat: 18.9438,
    center_lng: 72.8230,
    polygon_json: [
      [18.948, 72.818],
      [18.949, 72.827],
      [18.939, 72.828],
      [18.938, 72.819],
    ],
    current_owner_id: 'user_you',
    current_owner_name: 'You',
    total_runs: 18,
    last_captured_at: new Date().toISOString(),
  },
];

function readLocalTerritories(): any[] {
  try {
    const raw = fs.readFileSync(TERRITORIES_FILE, 'utf8');
    const data = JSON.parse(raw);
    if (!data.territories || data.territories.length === 0) {
      fs.writeFileSync(TERRITORIES_FILE, JSON.stringify({ territories: DEFAULT_TERRITORIES }, null, 2));
      return DEFAULT_TERRITORIES;
    }
    return data.territories;
  } catch (e: any) {
    return DEFAULT_TERRITORIES;
  }
}

function writeLocalTerritories(territories: any[]): void {
  try {
    fs.writeFileSync(TERRITORIES_FILE, JSON.stringify({ territories }, null, 2));
  } catch (e: any) {
    console.error('Error writing local territories:', e.message);
  }
}

async function initTerritoriesTable(sqlClient: any) {
  if (!sqlClient) return;
  try {
    console.log('🛠️  Checking/creating territories table in Neon DB...');
    await sqlClient`
      CREATE TABLE IF NOT EXISTS territories (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        city TEXT NOT NULL,
        color TEXT NOT NULL,
        center_lat DOUBLE PRECISION NOT NULL,
        center_lng DOUBLE PRECISION NOT NULL,
        polygon_json JSONB NOT NULL,
        current_owner_id TEXT DEFAULT 'user_you',
        current_owner_name TEXT DEFAULT 'You',
        total_runs INTEGER DEFAULT 1,
        last_captured_at TIMESTAMPTZ DEFAULT NOW()
      );
    `;
    await sqlClient`CREATE INDEX IF NOT EXISTS idx_territories_city ON territories (city);`;

    const countRes = await sqlClient`SELECT COUNT(*) as count FROM territories;`;
    if (parseInt(countRes[0].count) === 0) {
      for (const t of DEFAULT_TERRITORIES) {
        await sqlClient`
          INSERT INTO territories (
            id, name, city, color, center_lat, center_lng, polygon_json, current_owner_id, current_owner_name, total_runs
          ) VALUES (
            ${t.id}, ${t.name}, ${t.city}, ${t.color}, ${t.center_lat}, ${t.center_lng}, ${JSON.stringify(t.polygon_json)}::jsonb, ${t.current_owner_id}, ${t.current_owner_name}, ${t.total_runs}
          );
        `;
      }
      console.log('  ✅ Seeded default territories in Neon DB.');
    }
    console.log('  ✅ Territories table initialized in Neon DB.');
  } catch (err: any) {
    console.error('⚠️ Territories table init failed:', err.message);
  }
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

function readLocalOsmRoutes(): CachedOsmRoute[] {
  try {
    const raw = fs.readFileSync(OSM_ROUTES_FILE, 'utf8');
    const data = JSON.parse(raw);
    return data.cachedRoutes || [];
  } catch (e: any) {
    console.error('Error reading local OSM routes cache:', e.message);
    return [];
  }
}

function writeLocalOsmRoutes(cachedRoutes: CachedOsmRoute[]): void {
  try {
    fs.writeFileSync(OSM_ROUTES_FILE, JSON.stringify({ cachedRoutes }, null, 2));
  } catch (e: any) {
    console.error('Error writing local OSM routes cache:', e.message);
  }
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

// ─── OSM Route Cache Helpers ──────────────────────────────────────────────────

async function getCachedRoutes(lat: number, lng: number): Promise<any[] | null> {
  const distanceThresholdKm = 0.5; // 500 meters threshold

  const distanceKm = (lat1: number, lon1: number, lat2: number, lon2: number) => {
    const R = 6371;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLon = (lon2 - lon1) * Math.PI / 180;
    const a = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
              Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) *
              Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return R * c;
  };

  if (sql) {
    try {
      const rows = await sql`
        SELECT * FROM osm_routes
        WHERE lat BETWEEN ${lat - 0.01} AND ${lat + 0.01}
          AND lng BETWEEN ${lng - 0.01} AND ${lng + 0.01}
      `;
      for (const row of rows) {
        const d = distanceKm(lat, lng, Number(row.lat), Number(row.lng));
        if (d < distanceThresholdKm) {
          console.log(`🎯 Cache HIT in Neon DB for lat:${lat}, lng:${lng} (Distance: ${d.toFixed(3)}km)`);
          return typeof row.routes_json === 'string' ? JSON.parse(row.routes_json) : row.routes_json;
        }
      }
    } catch (err: any) {
      console.error('Neon osm_routes select failed, falling back to local file:', err.message);
    }
  }

  // Local file cache lookup
  const local = readLocalOsmRoutes();
  for (const item of local) {
    const d = distanceKm(lat, lng, item.lat, item.lng);
    if (d < distanceThresholdKm) {
      console.log(`🎯 Cache HIT in local JSON file for lat:${lat}, lng:${lng} (Distance: ${d.toFixed(3)}km)`);
      return item.routes;
    }
  }

  return null;
}

async function saveCachedRoutes(lat: number, lng: number, areaName: string, routes: any[]): Promise<void> {
  if (sql) {
    try {
      await sql`
        INSERT INTO osm_routes (
          lat, lng, area_name, routes_json
        ) VALUES (
          ${lat}, ${lng}, ${areaName}, ${JSON.stringify(routes)}
        )
      `;
      console.log(`💾 Cached ${routes.length} OSM routes in Neon DB.`);
      return;
    } catch (err: any) {
      console.error('Neon saveCachedRoutes failed, trying local file:', err.message);
    }
  }

  // Local file cache write
  const local = readLocalOsmRoutes();
  local.push({
    lat,
    lng,
    areaName,
    routes,
    createdAt: new Date().toISOString()
  });
  if (local.length > 100) {
    local.shift(); // Evict oldest
  }
  writeLocalOsmRoutes(local);
  console.log(`💾 Cached ${routes.length} OSM routes locally in JSON file.`);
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

// ─── Auth Routes ──────────────────────────────────────────────────────────────

const authHandlers = createAuthRoutes(sql);
app.post('/api/auth/signup', authHandlers.signup);
app.post('/api/auth/login', authHandlers.login);
app.get('/api/auth/me', requireAuth, authHandlers.getMe);
app.get('/api/auth/check-username', authHandlers.checkUsername);
app.put('/api/auth/profile', requireAuth, authHandlers.updateProfile);

// ─── Public Landing & Admin API Endpoints ─────────────────────────────────────

// Public: Get Landing Page Data (Settings & Published Reviews)
app.get('/api/public/landing-settings', async (req: Request, res: Response) => {
  try {
    let settingsObj: any = {};
    let reviewsList: any[] = [];

    if (sql) {
      const settingsRows = await sql`SELECT key, value FROM landing_settings;`;
      settingsRows.forEach((r: any) => {
        let val = r.value;
        if (typeof val === 'string') {
          try { val = JSON.parse(val); } catch(e){}
        }
        settingsObj[r.key] = val;
      });
      reviewsList = await sql`SELECT * FROM reviews WHERE is_published = TRUE ORDER BY created_at DESC;`;
    } else {
      const localAdmin = readLocalAdminData();
      settingsObj = localAdmin.landing_settings || {};
      reviewsList = (localAdmin.reviews || []).filter((r: any) => r.is_published);
    }

    const cleanNumber = (val: any, fallback: number) => {
      const num = Number(val);
      return isNaN(num) ? fallback : num;
    };
    const cleanString = (val: any, fallback: string) => {
      if (!val) return fallback;
      return String(val).replace(/^"|"$/g, '');
    };

    res.json({
      launchDaysLeft: cleanNumber(settingsObj.launch_days_left, 18),
      spotsClaimed: cleanNumber(settingsObj.spots_claimed, 4231),
      totalSpots: cleanNumber(settingsObj.total_spots, 5000),
      foundingPrice: cleanNumber(settingsObj.founding_price, 49),
      earlyBirdPrice: cleanNumber(settingsObj.early_bird_price, 4),
      announcementText: cleanString(
        settingsObj.announcement_text,
        '🚀 Founding member pricing ends when we launch — reserve now, lock the rate forever'
      ),
      reviews: reviewsList,
    });
  } catch (err: any) {
    console.error('Error fetching public landing settings:', err.message);
    res.status(500).json({ error: 'Failed to load landing data' });
  }
});

// Public: Submit Reservation / Waitlist
app.post('/api/public/reserve', async (req: Request, res: Response) => {
  try {
    const { name, email, planName, price } = req.body;
    if (!email || !email.includes('@')) {
      return res.status(400).json({ error: 'Valid email is required' });
    }

    const cleanEmail = String(email).trim().toLowerCase();

    let reservation: any = null;
    let newSpotsClaimed = 4231;

    if (sql) {
      // Check for duplicate email in Neon DB
      const existing = await sql`SELECT id FROM waitlist_reservations WHERE LOWER(email) = ${cleanEmail};`;
      if (existing && existing.length > 0) {
        return res.status(400).json({ error: 'This email is already registered on the waitlist.' });
      }

      const inserted = await sql`
        INSERT INTO waitlist_reservations (name, email, plan_name, price, status)
        VALUES (${name || 'Anonymous'}, ${cleanEmail}, ${planName || 'Waitlist'}, ${price || '$0'}, 'Confirmed')
        RETURNING *;
      `;
      reservation = inserted[0];

      // Increment spots claimed
      await sql`
        INSERT INTO landing_settings (key, value)
        VALUES ('spots_claimed', '4232'::jsonb)
        ON CONFLICT (key) DO UPDATE SET value = (COALESCE((landing_settings.value::text)::int, 4231) + 1)::text::jsonb;
      `;
      const currentSpots = await sql`SELECT value FROM landing_settings WHERE key = 'spots_claimed';`;
      if (currentSpots.length > 0) newSpotsClaimed = Number(currentSpots[0].value);
    } else {
      const localAdmin = readLocalAdminData();
      const exists = (localAdmin.reservations || []).some(
        (r: any) => r.email && String(r.email).trim().toLowerCase() === cleanEmail
      );
      if (exists) {
        return res.status(400).json({ error: 'This email is already registered on the waitlist.' });
      }

      reservation = {
        id: 'res_' + Date.now(),
        name: name || 'Anonymous',
        email: cleanEmail,
        plan_name: planName || 'Waitlist',
        price: price || '$0',
        status: 'Confirmed',
        created_at: new Date().toISOString(),
      };
      localAdmin.reservations.unshift(reservation);
      localAdmin.landing_settings.spots_claimed = (localAdmin.landing_settings.spots_claimed || 4231) + 1;
      newSpotsClaimed = localAdmin.landing_settings.spots_claimed;
      writeLocalAdminData(localAdmin);
    }

    res.json({ success: true, reservation, spotsClaimed: newSpotsClaimed });
  } catch (err: any) {
    if (err.code === '23505' || (err.message && err.message.includes('unique'))) {
      return res.status(400).json({ error: 'This email is already registered on the waitlist.' });
    }
    console.error('Error recording reservation:', err.message);
    res.status(500).json({ error: 'Failed to record reservation' });
  }
});

// Admin: Get Dashboard Overall Stats
app.get('/api/admin/stats', async (req: Request, res: Response) => {
  try {
    let usersCount = 0;
    let reservationsCount = 0;
    let spotsClaimed = 4231;
    let totalSpots = 5000;
    let launchDaysLeft = 18;
    let activitiesCount = 0;

    if (sql) {
      const uRes = await sql`SELECT COUNT(*) as count FROM users;`;
      usersCount = parseInt(uRes[0].count);

      const rRes = await sql`SELECT COUNT(*) as count FROM waitlist_reservations;`;
      reservationsCount = parseInt(rRes[0].count);

      const aRes = await sql`SELECT COUNT(*) as count FROM activities;`;
      activitiesCount = parseInt(aRes[0].count);

      const sRes = await sql`SELECT key, value FROM landing_settings;`;
      sRes.forEach((r: any) => {
        if (r.key === 'spots_claimed') spotsClaimed = Number(r.value);
        if (r.key === 'total_spots') totalSpots = Number(r.value);
        if (r.key === 'launch_days_left') launchDaysLeft = Number(r.value);
      });
    } else {
      const localAdmin = readLocalAdminData();
      usersCount = 12;
      reservationsCount = (localAdmin.reservations || []).length;
      spotsClaimed = localAdmin.landing_settings.spots_claimed || 4231;
      totalSpots = localAdmin.landing_settings.total_spots || 5000;
      launchDaysLeft = localAdmin.landing_settings.launch_days_left || 18;
      activitiesCount = readLocalActivities().length;
    }

    res.json({
      usersCount,
      reservationsCount,
      spotsClaimed,
      totalSpots,
      launchDaysLeft,
      activitiesCount,
      databaseConnected: sql !== null,
    });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to fetch admin stats' });
  }
});

// Admin: Landing Settings CRUD
app.get('/api/admin/landing-settings', async (req: Request, res: Response) => {
  try {
    if (sql) {
      const rows = await sql`SELECT key, value FROM landing_settings;`;
      const dict: any = {};
      rows.forEach((r: any) => (dict[r.key] = r.value));
      return res.json(dict);
    }
    const local = readLocalAdminData();
    res.json(local.landing_settings || {});
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

app.put('/api/admin/landing-settings', async (req: Request, res: Response) => {
  try {
    const settings = req.body;
    if (sql) {
      for (const [key, val] of Object.entries(settings)) {
        await sql`
          INSERT INTO landing_settings (key, value, updated_at)
          VALUES (${key}, ${JSON.stringify(val)}::jsonb, NOW())
          ON CONFLICT (key) DO UPDATE SET value = ${JSON.stringify(val)}::jsonb, updated_at = NOW();
        `;
      }
    } else {
      const local = readLocalAdminData();
      local.landing_settings = { ...local.landing_settings, ...settings };
      writeLocalAdminData(local);
    }
    res.json({ success: true, settings });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

// Admin: Reservations CRUD
app.get('/api/admin/reservations', async (req: Request, res: Response) => {
  try {
    if (sql) {
      const rows = await sql`SELECT * FROM waitlist_reservations ORDER BY created_at DESC;`;
      return res.json(rows);
    }
    const local = readLocalAdminData();
    res.json(local.reservations || []);
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to fetch reservations' });
  }
});

app.post('/api/admin/reservations', async (req: Request, res: Response) => {
  try {
    const { name, email, plan_name, price, status } = req.body;
    if (sql) {
      const rows = await sql`
        INSERT INTO waitlist_reservations (name, email, plan_name, price, status)
        VALUES (${name || 'Anonymous'}, ${email}, ${plan_name || 'Waitlist'}, ${price || '$0'}, ${status || 'Confirmed'})
        RETURNING *;
      `;
      return res.json(rows[0]);
    }
    const local = readLocalAdminData();
    const newRes = {
      id: 'res_' + Date.now(),
      name: name || 'Anonymous',
      email,
      plan_name: plan_name || 'Waitlist',
      price: price || '$0',
      status: status || 'Confirmed',
      created_at: new Date().toISOString(),
    };
    local.reservations.unshift(newRes);
    writeLocalAdminData(local);
    res.json(newRes);
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to add reservation' });
  }
});

app.put('/api/admin/reservations/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { status, plan_name, price } = req.body;
    if (sql) {
      const rows = await sql`
        UPDATE waitlist_reservations
        SET status = COALESCE(${status}, status),
            plan_name = COALESCE(${plan_name}, plan_name),
            price = COALESCE(${price}, price)
        WHERE id = ${id}::uuid
        RETURNING *;
      `;
      return res.json(rows[0]);
    }
    const local = readLocalAdminData();
    const index = local.reservations.findIndex((r: any) => r.id === id);
    if (index >= 0) {
      local.reservations[index] = { ...local.reservations[index], ...req.body };
      writeLocalAdminData(local);
      return res.json(local.reservations[index]);
    }
    res.status(404).json({ error: 'Reservation not found' });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to update reservation' });
  }
});

app.delete('/api/admin/reservations/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (sql) {
      await sql`DELETE FROM waitlist_reservations WHERE id = ${id}::uuid;`;
    } else {
      const local = readLocalAdminData();
      local.reservations = local.reservations.filter((r: any) => r.id !== id);
      writeLocalAdminData(local);
    }
    res.json({ success: true, id });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to delete reservation' });
  }
});

// Admin: Reviews CRUD
app.get('/api/admin/reviews', async (req: Request, res: Response) => {
  try {
    if (sql) {
      const rows = await sql`SELECT * FROM reviews ORDER BY created_at DESC;`;
      return res.json(rows);
    }
    const local = readLocalAdminData();
    res.json(local.reviews || []);
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to fetch reviews' });
  }
});

app.post('/api/admin/reviews', async (req: Request, res: Response) => {
  try {
    const { author_name, author_role, avatar_initials, avatar_color, quote, rating, is_published } = req.body;
    if (sql) {
      const rows = await sql`
        INSERT INTO reviews (author_name, author_role, avatar_initials, avatar_color, quote, rating, is_published)
        VALUES (${author_name}, ${author_role}, ${avatar_initials || 'VR'}, ${avatar_color || '#CCFF00'}, ${quote}, ${rating || 5}, ${is_published ?? true})
        RETURNING *;
      `;
      return res.json(rows[0]);
    }
    const local = readLocalAdminData();
    const newRev = {
      id: 'rev_' + Date.now(),
      author_name,
      author_role,
      avatar_initials: avatar_initials || 'VR',
      avatar_color: avatar_color || '#CCFF00',
      quote,
      rating: rating || 5,
      is_published: is_published ?? true,
      created_at: new Date().toISOString(),
    };
    local.reviews.unshift(newRev);
    writeLocalAdminData(local);
    res.json(newRev);
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to add review' });
  }
});

app.put('/api/admin/reviews/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const { author_name, author_role, quote, rating, is_published } = req.body;
    if (sql) {
      const rows = await sql`
        UPDATE reviews
        SET author_name = COALESCE(${author_name}, author_name),
            author_role = COALESCE(${author_role}, author_role),
            quote = COALESCE(${quote}, quote),
            rating = COALESCE(${rating}, rating),
            is_published = COALESCE(${is_published}, is_published)
        WHERE id = ${id}::uuid
        RETURNING *;
      `;
      return res.json(rows[0]);
    }
    const local = readLocalAdminData();
    const index = local.reviews.findIndex((r: any) => r.id === id);
    if (index >= 0) {
      local.reviews[index] = { ...local.reviews[index], ...req.body };
      writeLocalAdminData(local);
      return res.json(local.reviews[index]);
    }
    res.status(404).json({ error: 'Review not found' });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to update review' });
  }
});

app.delete('/api/admin/reviews/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    if (sql) {
      await sql`DELETE FROM reviews WHERE id = ${id}::uuid;`;
    } else {
      const local = readLocalAdminData();
      local.reviews = local.reviews.filter((r: any) => r.id !== id);
      writeLocalAdminData(local);
    }
    res.json({ success: true, id });
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to delete review' });
  }
});

// ─── Territory & City Conquest Endpoints ─────────────────────────────────────

// GET /api/territories?city=Malegaon
app.get('/api/territories', async (req: Request, res: Response) => {
  try {
    const city = req.query.city as string;
    let list: any[] = [];

    if (sql) {
      if (city) {
        list = await sql`SELECT * FROM territories WHERE LOWER(city) = LOWER(${city}) ORDER BY name ASC;`;
      } else {
        list = await sql`SELECT * FROM territories ORDER BY city ASC, name ASC;`;
      }
    } else {
      const all = readLocalTerritories();
      if (city) {
        list = all.filter((t: any) => t.city.toLowerCase() === city.toLowerCase());
      } else {
        list = all;
      }
    }

    const formatted = list.map((t: any) => ({
      id: t.id,
      name: t.name,
      city: t.city,
      color: t.color,
      centerLat: Number(t.center_lat ?? t.centerLat),
      centerLng: Number(t.center_lng ?? t.centerLng),
      polygon: typeof t.polygon_json === 'string' ? JSON.parse(t.polygon_json) : (t.polygon_json ?? t.polygon),
      currentOwnerId: t.current_owner_id ?? t.currentOwnerId,
      currentOwnerName: t.current_owner_name ?? t.currentOwnerName,
      totalRuns: Number(t.total_runs ?? t.totalRuns ?? 1),
      lastCapturedAt: t.last_captured_at ?? t.lastCapturedAt,
    }));

    res.json({ success: true, territories: formatted });
  } catch (err: any) {
    console.error('Error fetching territories:', err.message);
    res.status(500).json({ error: 'Failed to fetch territories' });
  }
});

// GET /api/territories/leaderboard?city=Malegaon
app.get('/api/territories/leaderboard', async (req: Request, res: Response) => {
  try {
    const city = (req.query.city as string) || 'Malegaon';
    let territoriesList: any[] = [];

    if (sql) {
      territoriesList = await sql`SELECT * FROM territories WHERE LOWER(city) = LOWER(${city});`;
    } else {
      const all = readLocalTerritories();
      territoriesList = all.filter((t: any) => t.city.toLowerCase() === city.toLowerCase());
    }

    const leaderMap: Record<string, { name: string; capturedCount: number; totalRuns: number; color: string }> = {};

    territoriesList.forEach((t: any) => {
      const ownerName = t.current_owner_name ?? t.currentOwnerName ?? 'Runner';
      const runs = Number(t.total_runs ?? t.totalRuns ?? 1);
      const color = t.color || '#CCFF00';

      if (!leaderMap[ownerName]) {
        leaderMap[ownerName] = { name: ownerName, capturedCount: 0, totalRuns: 0, color };
      }
      leaderMap[ownerName].capturedCount += 1;
      leaderMap[ownerName].totalRuns += runs;
    });

    const leaderboard = Object.values(leaderMap).sort((a, b) => b.capturedCount - a.capturedCount || b.totalRuns - a.totalRuns);

    res.json({
      city,
      totalTerritories: territoriesList.length,
      leaderboard: leaderboard.map((item, index) => ({
        rank: index + 1,
        ...item
      }))
    });
  } catch (err: any) {
    console.error('Error fetching city leaderboard:', err.message);
    res.status(500).json({ error: 'Failed to fetch city leaderboard' });
  }
});

// POST /api/territories/claim
app.post('/api/territories/claim', async (req: Request, res: Response) => {
  try {
    const { territoryId, ownerId, ownerName } = req.body;
    if (!territoryId) {
      return res.status(400).json({ error: 'territoryId is required' });
    }

    const newOwnerId = ownerId || 'user_you';
    const newOwnerName = ownerName || 'You';
    const nowIso = new Date().toISOString();

    let updatedTerritory: any = null;

    if (sql) {
      const updated = await sql`
        UPDATE territories
        SET current_owner_id = ${newOwnerId},
            current_owner_name = ${newOwnerName},
            total_runs = total_runs + 1,
            last_captured_at = NOW()
        WHERE id = ${territoryId}
        RETURNING *;
      `;
      if (updated.length > 0) updatedTerritory = updated[0];
    } else {
      const all = readLocalTerritories();
      const idx = all.findIndex((t: any) => t.id === territoryId);
      if (idx >= 0) {
        all[idx].current_owner_id = newOwnerId;
        all[idx].current_owner_name = newOwnerName;
        all[idx].total_runs = (all[idx].total_runs || 1) + 1;
        all[idx].last_captured_at = nowIso;
        writeLocalTerritories(all);
        updatedTerritory = all[idx];
      }
    }

    res.json({
      success: true,
      message: `Territory successfully claimed by ${newOwnerName}!`,
      territory: updatedTerritory
    });
  } catch (err: any) {
    console.error('Error claiming territory:', err.message);
    res.status(500).json({ error: 'Failed to claim territory' });
  }
});

// Admin: Get Registered Users
app.get('/api/admin/users', async (req: Request, res: Response) => {
  try {
    if (sql) {
      const rows = await sql`
        SELECT id, email, display_name, username, has_completed_onboarding, profile_data, created_at
        FROM users
        ORDER BY created_at DESC;
      `;
      return res.json(rows);
    }
    res.json([
      {
        id: 'usr_1',
        email: 'runner1@velocity.com',
        display_name: 'Alex Rivera',
        username: 'arivera',
        has_completed_onboarding: true,
        created_at: new Date().toISOString(),
      },
      {
        id: 'usr_2',
        email: 'cyclist99@velocity.com',
        display_name: 'Elena Rostova',
        username: 'erostova',
        has_completed_onboarding: true,
        created_at: new Date(Date.now() - 172800000).toISOString(),
      },
    ]);
  } catch (err: any) {
    res.status(500).json({ error: 'Failed to fetch registered users' });
  }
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

  // Fastest 5K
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

// Dynamic OSM Snapped Routes fetch endpoint with backend caching
app.get('/api/routes', async (req: Request, res: Response) => {
  const latVal = parseFloat(req.query.lat as string);
  const lngVal = parseFloat(req.query.lng as string);
  const areaName = (req.query.areaName as string) || 'Local Area';

  if (isNaN(latVal) || isNaN(lngVal)) {
    return res.status(400).json({ error: 'lat and lng must be valid numbers' });
  }

  try {
    // 1. Try cache lookup first
    const cached = await getCachedRoutes(latVal, lngVal);
    if (cached) {
      return res.json({ routes: cached });
    }

    // 2. Fetch live routes from OSM Overpass mirrors
    const routes = await fetchRealOSMRoutesBackend(latVal, lngVal, areaName);
    if (routes && routes.length > 0) {
      await saveCachedRoutes(latVal, lngVal, areaName, routes);
      return res.json({ routes });
    }

    res.status(404).json({ error: 'No vehicle roads found in this area' });
  } catch (err: any) {
    console.error('Error serving /api/routes:', err.message);
    res.status(500).json({ error: 'Internal server error fetching OSM routes' });
  }
});

// ─── OSM Route Fetching Backend Engine ───────────────────────────────────────

const fetchWithTimeout = async (url: string, options: any, timeoutMs: number) => {
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...options, signal: controller.signal });
    clearTimeout(id);
    return response;
  } catch (err) {
    clearTimeout(id);
    throw err;
  }
};

async function fetchFromMirrorBackend(url: string, query: string, timeoutMs: number): Promise<any[]> {
  try {
    const response = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'data=' + encodeURIComponent(query)
    }, timeoutMs);

    if (!response.ok) {
      throw new Error(`Mirror ${url} returned status ${response.status}`);
    }

    const data = await response.json() as any;
    if (!data || !data.elements || data.elements.length === 0) {
      throw new Error(`Mirror ${url} returned no elements`);
    }

    const ways = data.elements
      .filter((el: any) => el.type === 'way' && el.geometry && el.geometry.length >= 2)
      .map((el: any) => ({
        id: el.id,
        coords: el.geometry.map((pt: any) => [pt.lat, pt.lon] as [number, number]),
        name: el.tags?.name || 'Local Street'
      }));

    if (ways.length < 3) {
      throw new Error(`Mirror ${url} returned too few ways (${ways.length})`);
    }
    return ways;
  } catch (err: any) {
    throw err;
  }
}

async function fetchRealOSMRoutesBackend(lat: number, lng: number, areaName: string): Promise<any[] | null> {
  const radii = [1000, 2000, 3500];

  const endpoints = [
    'https://overpass.osm.ch/api/interpreter',
    'https://overpass-api.de/api/interpreter',
    'https://lz4.overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.nchc.org.tw/api/interpreter'
  ];

  for (const radius of radii) {
    const query = `[out:json][timeout:10];
way(around:${radius}, ${lat}, ${lng})["highway"~"^(residential|tertiary|secondary|primary|unclassified|service)$"];
out geom;`;

    try {
      console.log(`[OSM Engine] Querying all OSM mirrors in parallel at ${lat}, ${lng} radius ${radius}m`);
      const ways = await Promise.any(
        endpoints.map(url => fetchFromMirrorBackend(url, query, 5000))
      );

      const distanceMeters = (c1: [number, number], c2: [number, number]) => {
        const dLat = (c2[0] - c1[0]) * 111320;
        const dLng = (c2[1] - c1[1]) * 111320 * Math.cos(c1[0] * Math.PI / 180);
        return Math.sqrt(dLat * dLat + dLng * dLng);
      };

      const buildPath = (targetLengthKm: number, startWayIndex: number) => {
        const path: [number, number][] = [];
        const visitedWays = new Set<number>();
        
        let currentWay = ways[startWayIndex];
        path.push(...currentWay.coords);
        visitedWays.add(startWayIndex);

        let currentLengthMeters = 0;
        for (let i = 0; i < path.length - 1; i++) {
          currentLengthMeters += distanceMeters(path[i], path[i+1]);
        }

        const targetMeters = targetLengthKm * 1000;
        let iterations = 0;

        while (currentLengthMeters < targetMeters && iterations < 35) {
          iterations++;
          const lastPt = path[path.length - 1];
          let bestNextWayIdx = -1;
          let bestDistance = Infinity;
          let reverseCoords = false;

          for (let wIdx = 0; wIdx < ways.length; wIdx++) {
            if (visitedWays.has(wIdx)) continue;
            const w = ways[wIdx];
            
            const dStart = distanceMeters(lastPt, w.coords[0]);
            if (dStart < 45 && dStart < bestDistance) {
              bestDistance = dStart;
              bestNextWayIdx = wIdx;
              reverseCoords = false;
            }

            const dEnd = distanceMeters(lastPt, w.coords[w.coords.length - 1]);
            if (dEnd < 45 && dEnd < bestDistance) {
              bestDistance = dEnd;
              bestNextWayIdx = wIdx;
              reverseCoords = true;
            }
          }

          if (bestNextWayIdx !== -1) {
            const nextWay = ways[bestNextWayIdx];
            visitedWays.add(bestNextWayIdx);
            const coordsToAdd = reverseCoords ? [...nextWay.coords].reverse() : nextWay.coords;
            path.push(...coordsToAdd.slice(1));
            for (let i = 0; i < coordsToAdd.length - 1; i++) {
              currentLengthMeters += distanceMeters(coordsToAdd[i], coordsToAdd[i+1]);
            }
          } else {
            let closestWayIdx = -1;
            let minJump = Infinity;
            let reverseJump = false;

            for (let wIdx = 0; wIdx < ways.length; wIdx++) {
              if (visitedWays.has(wIdx)) continue;
              const w = ways[wIdx];
              const dStart = distanceMeters(lastPt, w.coords[0]);
              const dEnd = distanceMeters(lastPt, w.coords[w.coords.length - 1]);

              if (dStart < minJump) {
                minJump = dStart;
                closestWayIdx = wIdx;
                reverseJump = false;
              }
              if (dEnd < minJump) {
                minJump = dEnd;
                closestWayIdx = wIdx;
                reverseJump = true;
              }
            }

            if (closestWayIdx !== -1 && minJump < 350) {
              const nextWay = ways[closestWayIdx];
              visitedWays.add(closestWayIdx);
              const coordsToAdd = reverseJump ? [...nextWay.coords].reverse() : nextWay.coords;
              path.push(...coordsToAdd);
              currentLengthMeters += minJump;
              for (let i = 0; i < coordsToAdd.length - 1; i++) {
                currentLengthMeters += distanceMeters(coordsToAdd[i], coordsToAdd[i+1]);
              }
            } else {
              break;
            }
          }
        }

        if (path.length > 3 && distanceMeters(path[path.length - 1], path[0]) < 500) {
          path.push(path[0]);
        }

        return {
          path,
          lengthKm: currentLengthMeters / 1000
        };
      };

      const ts = Date.now();
      const routes: any[] = [];
      
      let closestToCenterIdx = 0;
      let minDist = Infinity;
      ways.forEach((w: any, idx: number) => {
        const d = distanceMeters([lat, lng], w.coords[0]);
        if (d < minDist) {
          minDist = d;
          closestToCenterIdx = idx;
        }
      });

      // Route 1: Snap Run (3-5 km)
      const route1Data = buildPath(3.8, closestToCenterIdx);
      routes.push({
        id: `gen-run-${ts}`,
        title: `${areaName} Snapped Run`,
        type: 'run',
        distance: `${route1Data.lengthKm.toFixed(1)} km`,
        elevation: `+${Math.round(route1Data.lengthKm * 8)}m`,
        difficulty: route1Data.lengthKm > 8 ? 'Hard' : route1Data.lengthKm > 5 ? 'Moderate' : 'Easy',
        rating: 4.8,
        duration: `${Math.round(route1Data.lengthKm * 5.5)}-${Math.round(route1Data.lengthKm * 6.5)} mins`,
        startPoint: ways[closestToCenterIdx]?.name || `${areaName} Trailhead`,
        description: `A snapped running route near ${areaName} following actual paved vehicle streets.`,
        color: '#2F80ED',
        coordinates: route1Data.path
      });

      const startIdx2 = Math.floor(ways.length * 0.3) % ways.length;
      const route2Data = buildPath(9.5, startIdx2);
      routes.push({
        id: `gen-cycle-${ts + 1}`,
        title: `${areaName} Snapped Ride`,
        type: 'cycle',
        distance: `${route2Data.lengthKm.toFixed(1)} km`,
        elevation: `+${Math.round(route2Data.lengthKm * 12)}m`,
        difficulty: route2Data.lengthKm > 15 ? 'Hard' : route2Data.lengthKm > 8 ? 'Moderate' : 'Easy',
        rating: 4.7,
        duration: `${Math.round(route2Data.lengthKm * 2.5)}-${Math.round(route2Data.lengthKm * 3.5)} mins`,
        startPoint: ways[startIdx2]?.name || `${areaName} Cycleway`,
        description: `A snapped road cycling route following residential streets and main road vehicle lanes.`,
        color: '#FF5722',
        coordinates: route2Data.path
      });

      const startIdx3 = Math.floor(ways.length * 0.6) % ways.length;
      const route3Data = buildPath(6.8, startIdx3);
      routes.push({
        id: `gen-trail-${ts + 2}`,
        title: `${areaName} Snapped Trail`,
        type: 'run',
        distance: `${route3Data.lengthKm.toFixed(1)} km`,
        elevation: `+${Math.round(route3Data.lengthKm * 10)}m`,
        difficulty: route3Data.lengthKm > 8 ? 'Hard' : route3Data.lengthKm > 5 ? 'Moderate' : 'Easy',
        rating: 4.9,
        duration: `${Math.round(route3Data.lengthKm * 5.5)}-${Math.round(route3Data.lengthKm * 6.5)} mins`,
        startPoint: ways[startIdx3]?.name || `${areaName} Park Road`,
        description: `A challenging scenic route traversing connected paved vehicle roadways near ${areaName}.`,
        color: '#10B981',
        coordinates: route3Data.path
      });

      if (routes.every(r => r.coordinates.length >= 2)) {
        return routes;
      }
    } catch (err: any) {
      console.warn(`[OSM Engine] Parallel fetch failed for radius ${radius}m:`, err.message);
    }
  }

  return null;
}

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
      console.log('  ✅ Neon database activities table checks passed.');

      await sql`
        CREATE TABLE IF NOT EXISTS osm_routes (
          id SERIAL PRIMARY KEY,
          lat DOUBLE PRECISION NOT NULL,
          lng DOUBLE PRECISION NOT NULL,
          area_name TEXT NOT NULL,
          routes_json JSONB NOT NULL,
          created_at TIMESTAMPTZ DEFAULT NOW()
        )
      `;
      console.log('  ✅ Neon database osm_routes table checks passed.');

      // Initialize auth tables
      await initAuthTables(sql);
      // Initialize admin tables
      await initAdminTables(sql);
      // Initialize territories table
      await initTerritoriesTable(sql);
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
  console.log(`    GET  /api/routes            Fetch cached/dynamic OSM routes`);
  console.log('');
});
