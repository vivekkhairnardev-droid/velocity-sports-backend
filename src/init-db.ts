import { neon, neonConfig } from '@neondatabase/serverless';
import * as dotenv from 'dotenv';
import path from 'path';
import axios from 'axios';
import https from 'https';

dotenv.config({ path: path.join(__dirname, '../.env') });

let dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  console.error('❌ DATABASE_URL is not set in .env');
  process.exit(1);
}

const cleanUrl = dbUrl.replace('-pooler.', '.').split('?')[0];

console.log('🔗 Connecting to Neon DB over IPv4 HTTPS...');
console.log('  Clean Host:', cleanUrl.replace(/:[^:@]+@/, ':****@'));

// Force IPv4 in HTTPS agent
const agent = new https.Agent({ family: 4 });

neonConfig.fetchFunction = async (url: string, init?: any) => {
  try {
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
  } catch (err: any) {
    console.error('Fetch error:', err.message);
    throw err;
  }
};

const sql = neon(cleanUrl);

async function initDb() {
  try {
    console.log('\n🛠️ Creating "activities" table...');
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
        gps_points JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        synced_at TIMESTAMPTZ DEFAULT NOW()
      );
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_activities_date ON activities (date DESC);`;
    await sql`CREATE INDEX IF NOT EXISTS idx_activities_type ON activities (type);`;
    console.log('  ✅ "activities" table & indexes created successfully!');

    console.log('\n🛠️ Creating "osm_routes" table...');
    await sql`
      CREATE TABLE IF NOT EXISTS osm_routes (
        id SERIAL PRIMARY KEY,
        lat DOUBLE PRECISION NOT NULL,
        lng DOUBLE PRECISION NOT NULL,
        area_name TEXT NOT NULL,
        routes_json JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW()
      );
    `;
    await sql`CREATE INDEX IF NOT EXISTS idx_osm_routes_coords ON osm_routes (lat, lng);`;
    console.log('  ✅ "osm_routes" table & indexes created successfully!');

    const actCount = await sql`SELECT COUNT(*) as count FROM activities;`;
    const routeCount = await sql`SELECT COUNT(*) as count FROM osm_routes;`;

    console.log('\n🎉 SUCCESS! ALL TABLES CREATED IN NEON POSTGRESQL!');
    console.log(`  📊 "activities" table count: ${actCount[0].count}`);
    console.log(`  📊 "osm_routes" table count: ${routeCount[0].count}\n`);
  } catch (err: any) {
    console.error('❌ Database error:', err);
    process.exit(1);
  }
}

initDb();
