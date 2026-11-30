// Postgres access for ReentryApp.
//
// Production and staging talk to Neon through DATABASE_URL (the pooled
// connection string). Without DATABASE_URL, outside production, the app runs
// on PGlite: a real Postgres compiled to WebAssembly that lives in memory, so
// tests and quick local runs need no database server. Both share one schema
// (migrations/001_init.sql) and one query(text, params) API.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SCHEMA_SQL = fs.readFileSync(path.join(__dirname, 'migrations', '001_init.sql'), 'utf8');

// Return ids as numbers (they fit easily) and dates as 'YYYY-MM-DD' strings,
// which is what the SQLite build sent to the browser.
const INT8 = 20;
const DATE = 1082;

async function createPgDb(connectionString) {
  const { default: pg } = await import('pg');
  pg.types.setTypeParser(INT8, (v) => (v === null ? null : Number(v)));
  pg.types.setTypeParser(DATE, (v) => v);
  const pool = new pg.Pool({ connectionString, max: Number(process.env.PG_POOL_MAX || 5) });
  pool.on('error', (err) => console.error('[db] idle client error:', err.message));
  return {
    kind: 'postgres',
    query: (text, params = []) => pool.query(text, params),
    close: () => pool.end(),
  };
}

async function createPgliteDb() {
  const { PGlite, types } = await import('@electric-sql/pglite');
  const db = new PGlite({
    parsers: {
      [types.INT8]: (v) => (v === null ? null : Number(v)),
      [types.DATE]: (v) => v,
    },
  });
  await db.exec(SCHEMA_SQL);
  return {
    kind: 'pglite',
    query: (text, params = []) => db.query(text, params),
    close: () => db.close(),
  };
}

export async function createDb(env = process.env) {
  if (env.DATABASE_URL) return createPgDb(env.DATABASE_URL);
  if (env.NODE_ENV === 'production') {
    throw new Error('DATABASE_URL must be set in production.');
  }
  console.warn('[db] DATABASE_URL is not set: using an in-memory Postgres (PGlite). Data is lost on restart.');
  return createPgliteDb();
}
