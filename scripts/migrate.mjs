// Applies every migrations/NNN_*.sql file to the database in DATABASE_URL_UNPOOLED
// (or DATABASE_URL). Every statement uses IF NOT EXISTS, so re-running is safe.
//   DATABASE_URL_UNPOOLED=postgres://... npm run migrate
import pg from 'pg';
import { SCHEMA_SQL } from '../db.js';

const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
if (!url) {
  console.error('Set DATABASE_URL_UNPOOLED (or DATABASE_URL) first.');
  process.exit(1);
}
const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query(SCHEMA_SQL);
  console.log('Schema is up to date.');
} finally {
  await client.end();
}
