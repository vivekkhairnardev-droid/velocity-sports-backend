import { neon } from '@neondatabase/serverless';
import * as dotenv from 'dotenv';
import path from 'path';

dotenv.config({ path: path.join(__dirname, '../.env') });

const dbUrl = process.env.DATABASE_URL;
if (!dbUrl) {
  console.error('❌ DATABASE_URL is not set in .env');
  process.exit(1);
}

console.log('🔗 Connecting to Neon DB...');
const sql = neon(dbUrl);

async function run() {
  try {
    const result = await sql`SELECT COUNT(*) as count FROM activities`;
    console.log('📊 Total activities in Neon DB:', result[0].count);

    const rows = await sql`SELECT id, title, type, distance_km, duration_seconds FROM activities`;
    console.log('🏃‍♂️ Activities List:');
    console.table(rows);
  } catch (err: any) {
    console.error('❌ Failed to query Neon DB:', err.message);
    process.exit(1);
  }
}

run();
