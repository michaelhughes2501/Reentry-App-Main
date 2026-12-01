// Copies every row from an old reentry.db (SQLite) into Postgres, then moves
// each identity sequence past the highest copied id. Run it on a Neon branch
// first, then on the main branch:
//   npm i --no-save better-sqlite3
//   DATABASE_URL_UNPOOLED=postgres://... node scripts/import-sqlite.mjs ./reentry.db
// Everything runs in one transaction; re-running skips ids that already exist.
import pg from 'pg';

// Parent tables first so foreign keys hold.
export const TABLES = {
  users: ['id', 'name', 'email', 'password_hash', 'location', 'parole_status', 'release_date', 'created_at'],
  resources: ['id', 'title', 'category', 'description', 'phone', 'website', 'address', 'city'],
  jobs: ['id', 'title', 'company', 'description', 'location', 'salary', 'felon_friendly', 'posted_by', 'created_at'],
  housing: ['id', 'title', 'address', 'city', 'rent', 'description', 'felon_friendly', 'contact', 'created_at'],
  community_posts: ['id', 'user_id', 'content', 'category', 'likes', 'created_at'],
  roll_calls: ['id', 'user_id', 'check_in_date', 'location', 'notes', 'status', 'created_at'],
};
const BOOLEAN = new Set(['felon_friendly']);
const TIMESTAMP = new Set(['created_at']);

// SQLite stored booleans as 0/1 and datetime('now') as UTC text with no zone.
export function toPg(column, value) {
  if (value === null || value === undefined) return null;
  if (BOOLEAN.has(column)) return Boolean(value);
  if (TIMESTAMP.has(column) && typeof value === 'string' && !/[zZ]$|[+-]\d\d:?\d\d$/.test(value)) {
    return `${value.replace(' ', 'T')}Z`;
  }
  if (column === 'release_date' && value === '') return null;
  return value;
}

async function main() {
  const file = process.argv[2];
  const url = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!file || !url) {
    console.error('Usage: DATABASE_URL_UNPOOLED=... node scripts/import-sqlite.mjs path/to/reentry.db');
    process.exit(1);
  }
  const { default: Database } = await import('better-sqlite3');
  const sqlite = new Database(file, { readonly: true });
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query('BEGIN');
    for (const [table, columns] of Object.entries(TABLES)) {
      const rows = sqlite.prepare(`SELECT ${columns.join(', ')} FROM ${table}`).all();
      const placeholders = columns.map((_, i) => `$${i + 1}`).join(', ');
      const sql = `INSERT INTO ${table} (${columns.join(', ')}) OVERRIDING SYSTEM VALUE VALUES (${placeholders}) ON CONFLICT (id) DO NOTHING`;
      let copied = 0;
      for (const row of rows) {
        const result = await client.query(sql, columns.map((c) => toPg(c, row[c])));
        copied += result.rowCount;
      }
      await client.query(
        `SELECT setval(pg_get_serial_sequence('${table}', 'id'), COALESCE((SELECT MAX(id) FROM ${table}), 0) + 1, false)`,
      );
      const { rows: [count] } = await client.query(`SELECT COUNT(*)::int AS n FROM ${table}`);
      console.log(`${table}: ${rows.length} in SQLite, ${copied} copied, ${count.n} now in Postgres`);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('Import failed, nothing was saved:', err.message);
    process.exitCode = 1;
  } finally {
    await client.end();
    sqlite.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
