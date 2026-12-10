import express from 'express';
import { createDb } from './db.js';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import cors from 'cors';
import path from 'path';
import helmet from 'helmet';
import { rateLimit } from 'express-rate-limit';
import { fileURLToPath, pathToFileURL } from 'url';

// ESM has no __dirname — derive it from import.meta.url.
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;
app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));

// Require JWT_SECRET in production to prevent use of an insecure default.
if (process.env.NODE_ENV === 'production' && !process.env.JWT_SECRET) {
  console.error('FATAL: JWT_SECRET environment variable must be set in production.');
  process.exit(1);
}
const JWT_SECRET = process.env.JWT_SECRET || 'reentry-app-dev-secret-2024';

// Middleware to log requests - this will help you see if the frontend hits /register instead of /login
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) console.log(`[${new Date().toISOString()}] ${req.method} ${req.path}`);
  next();
});

// Helmet's default CSP (script-src 'self', script-src-attr 'none') applies
// unchanged: the SPA script lives in public/spa.js and binds its handlers with
// addEventListener, so no inline <script> or on*="" attributes are needed.
app.use(helmet());
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 100 // limit each IP to 100 requests per windowMs
});
app.use('/api/', limiter);

app.use(cors({ origin: true, credentials: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// Init DB: Neon Postgres through DATABASE_URL; in-memory PGlite for tests and
// quick local runs (see db.js). Tables come from migrations/001_init.sql.
const db = await createDb();
const one = async (text, params) => (await db.query(text, params)).rows[0];
const all = async (text, params) => (await db.query(text, params)).rows;

// Seed resources if empty
const resCount = await one('SELECT COUNT(*)::int AS c FROM resources');
if (resCount.c === 0) {
  const seed = [
    ['Reentry Council', 'Legal', 'Free legal aid for formerly incarcerated', '1-800-555-0101', 'reentrycouncil.org', 'Nationwide'],
    ['Second Chance Jobs', 'Employment', 'Job placement for felons', '1-800-555-0102', 'secondchancejobs.org', 'Nationwide'],
    ['Fresh Start Housing', 'Housing', 'Transitional housing assistance', '1-800-555-0103', 'freshstarthousing.org', 'Nationwide'],
    ['Recovery Center', 'Mental Health', 'Counseling and support groups', '1-800-555-0104', 'recoverycenters.org', 'Nationwide'],
    ['GED + Skills Training', 'Education', 'Free education programs', '1-800-555-0105', 'adultlearning.org', 'Nationwide'],
    ['Food Bank Network', 'Food', 'Emergency food assistance', '1-800-555-0106', 'foodbank.org', 'Nationwide'],
  ];
  for (const r of seed) {
    await db.query('INSERT INTO resources (title, category, description, phone, website, city) VALUES ($1, $2, $3, $4, $5, $6)', r);
  }
}

// Auth middleware
function auth(req, res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
}

// Input validation helpers
const MAX_STRING = 500;
const MAX_CONTENT = 2000;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function sanitizeStr(val, maxLen = MAX_STRING) {
  if (typeof val !== 'string') return '';
  return val.trim().slice(0, maxLen);
}

function validEmail(email) {
  return typeof email === 'string' && EMAIL_RE.test(email.trim()) && email.trim().length <= 254;
}

// --- AUTH ---
app.post('/api/auth/register', async (req, res) => {
  try {
    const email = sanitizeStr(req.body.email, 254);
    const password = req.body.password;
    const name = sanitizeStr(req.body.name || req.body.displayName);
    const location = sanitizeStr(req.body.location);
    // release_date is a Postgres date: keep only a real YYYY-MM-DD value.
    const rawRelease = sanitizeStr(req.body.release_date, 10);
    const release_date = /^\d{4}-\d{2}-\d{2}$/.test(rawRelease) && !Number.isNaN(Date.parse(rawRelease)) ? rawRelease : null;

    if (!name || !email || !password) return res.status(400).json({ error: 'Registration failed: name, email, and password are all required.' });
    if (!validEmail(email)) return res.status(400).json({ error: 'Invalid email format.' });
    if (password.length < 8 || password.length > 128) return res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });

    const existing = await one('SELECT id FROM users WHERE email = $1', [email]);
    if (existing) return res.status(409).json({ error: 'Email already registered' });
    const hash = await bcrypt.hash(password, 12);
    let created;
    try {
      created = await one('INSERT INTO users (name, email, password_hash, location, release_date) VALUES ($1, $2, $3, $4, $5) RETURNING id', [name, email, hash, location || null, release_date || null]);
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'Email already registered' });
      throw err;
    }
    const user = { id: created.id, name, email, location };
    const token = jwt.sign({ id: user.id, email }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user });
  } catch (e) {
    console.error('Register error:', e.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const email = sanitizeStr(req.body.email, 254);
    const password = req.body.password;
    if (!email || !password) return res.status(400).json({ error: 'Login failed: Email and password are required.' });

    const user = await one('SELECT * FROM users WHERE email = $1', [email]);
    if (!user) return res.status(401).json({ error: 'Invalid credentials' });
    const ok = await bcrypt.compare(password, user.password_hash);
    if (!ok) return res.status(401).json({ error: 'Invalid credentials' });
    const token = jwt.sign({ id: user.id, email: user.email }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: { id: user.id, name: user.name, email: user.email, location: user.location } });
  } catch (e) {
    console.error('Login error:', e.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- RESOURCES ---
app.get('/api/resources', async (req, res) => {
  const { category } = req.query;
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const offset = (page - 1) * limit;
  let rows;
  if (category) {
    rows = await all('SELECT * FROM resources WHERE category = $1 ORDER BY title LIMIT $2 OFFSET $3', [category, limit, offset]);
  } else {
    rows = await all('SELECT * FROM resources ORDER BY category, title LIMIT $1 OFFSET $2', [limit, offset]);
  }
  res.json(rows);
});

// --- JOBS ---
app.get('/api/jobs', async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const offset = (page - 1) * limit;
  const rows = await all('SELECT * FROM jobs ORDER BY created_at DESC LIMIT $1 OFFSET $2', [limit, offset]);
  res.json(rows);
});

app.post('/api/jobs', auth, async (req, res) => {
  try {
    const title = sanitizeStr(req.body.title);
    const company = sanitizeStr(req.body.company);
    const description = sanitizeStr(req.body.description, MAX_CONTENT);
    const location = sanitizeStr(req.body.location);
    const salary = sanitizeStr(req.body.salary);
    const felon_friendly = req.body.felon_friendly;
    if (!title || !company) return res.status(400).json({ error: 'Title and company required' });
    const created = await one('INSERT INTO jobs (title, company, description, location, salary, felon_friendly, posted_by) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id', [title, company, description, location, salary, felon_friendly !== false, req.user.id]);
    res.json({ id: created.id, title, company, description, location, salary, felon_friendly: felon_friendly !== false });
  } catch (e) {
    console.error('Create job error:', e.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- HOUSING ---
app.get('/api/housing', async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const offset = (page - 1) * limit;
  const rows = await all('SELECT * FROM housing ORDER BY created_at DESC LIMIT $1 OFFSET $2', [limit, offset]);
  res.json(rows);
});

app.post('/api/housing', auth, async (req, res) => {
  try {
    const title = sanitizeStr(req.body.title);
    const address = sanitizeStr(req.body.address);
    const city = sanitizeStr(req.body.city);
    const rent = Math.max(0, parseInt(req.body.rent, 10) || 0);
    const description = sanitizeStr(req.body.description, MAX_CONTENT);
    const contact = sanitizeStr(req.body.contact);
    const felon_friendly = req.body.felon_friendly;
    if (!title) return res.status(400).json({ error: 'Title required' });
    const created = await one('INSERT INTO housing (title, address, city, rent, description, contact, felon_friendly) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id', [title, address, city, rent, description, contact, felon_friendly !== false]);
    res.json({ id: created.id, title, address, city, rent, description, contact });
  } catch (e) {
    console.error('Create housing error:', e.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- COMMUNITY ---
app.get('/api/community', async (req, res) => {
  const rows = await all(`
    SELECT cp.*, u.name as username, u.name as author_name, u.name as "displayName"
    FROM community_posts cp
    LEFT JOIN users u ON cp.user_id = u.id
    ORDER BY cp.created_at DESC
    LIMIT 50
  `);
  res.json(rows);
});

app.post('/api/community', auth, async (req, res) => {
  try {
    const content = sanitizeStr(req.body.content, MAX_CONTENT);
    const category = sanitizeStr(req.body.category) || 'general';
    if (!content) return res.status(400).json({ error: 'Content required' });
    const created = await one('INSERT INTO community_posts (content, category, user_id) VALUES ($1, $2, $3) RETURNING id', [content, category, req.user.id]);
    const post = await one('SELECT cp.*, u.name as username FROM community_posts cp LEFT JOIN users u ON cp.user_id = u.id WHERE cp.id = $1', [created.id]);
    res.json(post || { id: created.id, content, category });
  } catch (e) {
    console.error('Create community post error:', e.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- ROLL CALL ---
app.get('/api/rollcall', auth, async (req, res) => {
  const rows = await all('SELECT * FROM roll_calls WHERE user_id = $1 ORDER BY check_in_date DESC LIMIT 30', [req.user.id]);
  res.json(rows);
});

app.post('/api/rollcall', auth, async (req, res) => {
  try {
    const today = new Date().toISOString().split('T')[0];
    const existing = await one('SELECT id FROM roll_calls WHERE user_id = $1 AND check_in_date = $2', [req.user.id, today]);
    if (existing) return res.status(409).json({ error: 'Already checked in today', date: today });
    const location = sanitizeStr(req.body.location);
    const notes = sanitizeStr(req.body.notes, MAX_CONTENT);
    try {
      await db.query('INSERT INTO roll_calls (user_id, check_in_date, location, notes) VALUES ($1, $2, $3, $4)', [req.user.id, today, location, notes]);
    } catch (err) {
      // Two check-ins at the same moment: the unique (user_id, check_in_date) rule catches the second.
      if (err.code === '23505') return res.status(409).json({ error: 'Already checked in today', date: today });
      throw err;
    }
    res.json({ success: true, date: today, message: 'Check-in recorded!' });
  } catch (e) {
    console.error('Roll call error:', e.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Unmatched /api routes return JSON 404 (not the SPA shell).
app.use('/api', (req, res) => {
  res.status(404).json({ error: 'Not found' });
});

// Errors from async /api handlers answer as JSON instead of an HTML page.
// eslint-disable-next-line no-unused-vars
app.use('/api', (err, req, res, next) => {
  console.error('API error:', err.message);
  res.status(500).json({ error: 'Internal server error' });
});

// SPA fallback — serve index.html for any non-API GET. Express 5 / path-to-regexp
// v8 rejects the bare '*' string, so match with a RegExp catch-all.
app.get(/.*/, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Boot only when run directly (`node server.js`), not when imported by tests.
export { db };

const isMain = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) {
  app.listen(PORT, () => {
    console.log(`ReentryApp running on http://localhost:${PORT}`);
  });
}

export default app;
