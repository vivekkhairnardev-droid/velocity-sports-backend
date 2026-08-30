import { neon, neonConfig } from '@neondatabase/serverless';
import * as dotenv from 'dotenv';
import path from 'path';
import axios from 'axios';
import https from 'https';

dotenv.config({ path: path.join(__dirname, '../.env') });

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  console.error('❌ DATABASE_URL is not set in .env');
  process.exit(1);
}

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

const cleanUrl = dbUrl.replace('-pooler.', '.').split('?')[0];
console.log('🔗 Testing Neon DB connection...');

const sql = neon(cleanUrl);

async function run() {
  try {
    const result = await sql`SELECT COUNT(*) as count FROM activities`;
    console.log('✅ Connected to Neon DB! Total activities:', result[0].count);

    const routes = await sql`SELECT COUNT(*) as count FROM osm_routes`;
    console.log('✅ OSM cached routes count:', routes[0].count);
  } catch (err: any) {
    console.error('❌ Failed to query Neon DB:', err.message);
    process.exit(1);
  }
}

run();
