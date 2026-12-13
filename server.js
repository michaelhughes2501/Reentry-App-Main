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
// extensions: /privacy serves public/privacy.html (and /terms, /child-safety, /delete-account).
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// Init DB: Neon Postgres through DATABASE_URL; in-memory PGlite for tests and
// quick local runs (see db.js). Tables come from migrations/001_init.sql.
const db = await createDb();
const one = async (text, params) => (await db.query(text, params)).rows[0];
const all = async (text, params) => (await db.query(text, params)).rows;

// Seed resources if empty
const resCount = await one('SELECT COUNT(*)::int AS c FROM resources');
if (resCount.c === 0) {
  // Real national services only: these numbers and sites are published by the services themselves.
  const seed = [
    ['988 Suicide & Crisis Lifeline', 'Mental Health', 'Free, confidential support 24/7 for anyone in emotional distress or crisis. Call or text 988.', '988', '988lifeline.org', 'Nationwide'],
    ['SAMHSA National Helpline', 'Mental Health', 'Free, confidential treatment referral and information for mental health and substance use, 24/7.', '1-800-662-4357', 'samhsa.gov/find-help/helplines/national-helpline', 'Nationwide'],
    ['211 (United Way)', 'Housing', 'Connects you to local help with housing, utilities, food and other needs. Dial 211.', '211', '211.org', 'Nationwide'],
    ['CareerOneStop / American Job Centers', 'Employment', 'Free job search help, training and reentry employment services from the U.S. Department of Labor.', '1-877-872-5627', 'careeronestop.org', 'Nationwide'],
    ['LawHelp.org', 'Legal', 'Find free legal aid programs in your state, including help with records and housing problems.', '', 'lawhelp.org', 'Nationwide'],
    ['USDA National Hunger Hotline', 'Food', 'Finds food banks, meal sites and other food help near you (weekdays).', '1-866-348-6479', 'fns.usda.gov/partnerships/national-hunger-clearinghouse', 'Nationwide'],
    ['GED Testing Service', 'Education', 'Official GED prep and testing information, including where to test near you.', '', 'ged.com', 'Nationwide'],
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

// Same as auth, but signed-out requests continue with req.user unset.
function optionalAuth(req, _res, next) {
  const token = req.headers.authorization?.replace('Bearer ', '');
  if (token) {
    try { req.user = jwt.verify(token, JWT_SECRET); } catch { /* treat as signed out */ }
  }
  next();
}

// Admins review reports. ADMIN_EMAILS is a comma-separated list of member emails.
function isAdminEmail(email) {
  const admins = (process.env.ADMIN_EMAILS || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
  return !!email && admins.includes(String(email).toLowerCase());
}
function adminOnly(req, res, next) {
  if (!isAdminEmail(req.user?.email)) return res.status(403).json({ error: 'Admins only' });
  next();
}

// Ids of members this member blocked or who blocked this member (hidden both ways).
async function hiddenUserIds(userId) {
  if (!userId) return [];
  const rows = await all(
    'SELECT blocked_id AS id FROM blocks WHERE blocker_id = $1 UNION SELECT blocker_id AS id FROM blocks WHERE blocked_id = $1',
    [userId]
  );
  return rows.map((r) => r.id);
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
    if (typeof password !== 'string' || password.length < 8 || password.length > 128) return res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
    if (req.body.age_confirmed !== true) return res.status(400).json({ error: 'You must be 18 or older to join.' });
    if (req.body.accepted_terms !== true) return res.status(400).json({ error: 'Please accept the Terms and Privacy Policy to join.' });

    const existing = await one('SELECT id FROM users WHERE email = $1', [email]);
    if (existing) return res.status(409).json({ error: 'Email already registered' });
    const hash = await bcrypt.hash(password, 12);
    let created;
    try {
      created = await one('INSERT INTO users (name, email, password_hash, location, release_date, terms_accepted_at) VALUES ($1, $2, $3, $4, $5, now()) RETURNING id', [name, email, hash, location || null, release_date || null]);
    } catch (err) {
      if (err.code === '23505') return res.status(409).json({ error: 'Email already registered' });
      throw err;
    }
    const user = { id: created.id, name, email, location, is_admin: isAdminEmail(email) };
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
    res.json({ token, user: { id: user.id, name: user.name, email: user.email, location: user.location, created_at: user.created_at, is_admin: isAdminEmail(user.email) } });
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
app.get('/api/jobs', optionalAuth, async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const offset = (page - 1) * limit;
  const hidden = await hiddenUserIds(req.user?.id);
  const rows = await all('SELECT * FROM jobs WHERE posted_by IS NULL OR NOT (posted_by = ANY($3::bigint[])) ORDER BY created_at DESC LIMIT $1 OFFSET $2', [limit, offset, hidden]);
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
app.get('/api/housing', optionalAuth, async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 50));
  const offset = (page - 1) * limit;
  const hidden = await hiddenUserIds(req.user?.id);
  const rows = await all('SELECT * FROM housing WHERE posted_by IS NULL OR NOT (posted_by = ANY($3::bigint[])) ORDER BY created_at DESC LIMIT $1 OFFSET $2', [limit, offset, hidden]);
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
    const created = await one('INSERT INTO housing (title, address, city, rent, description, contact, felon_friendly, posted_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id', [title, address, city, rent, description, contact, felon_friendly !== false, req.user.id]);
    res.json({ id: created.id, title, address, city, rent, description, contact });
  } catch (e) {
    console.error('Create housing error:', e.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// --- COMMUNITY ---
app.get('/api/community', optionalAuth, async (req, res) => {
  const hidden = await hiddenUserIds(req.user?.id);
  const rows = await all(`
    SELECT cp.*, u.name as username, u.name as author_name, u.name as "displayName"
    FROM community_posts cp
    LEFT JOIN users u ON cp.user_id = u.id
    WHERE cp.user_id IS NULL OR NOT (cp.user_id = ANY($1::bigint[]))
    ORDER BY cp.created_at DESC
    LIMIT 50
  `, [hidden]);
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

// --- MEMBER SAFETY: block, report, delete account ---
// Fixed table names per report type. A Map, so only these exact keys match
// (a plain object would also match inherited keys such as "constructor").
const REPORT_TABLES = new Map([['post', 'community_posts'], ['job', 'jobs'], ['housing', 'housing'], ['user', 'users']]);
const REPORT_REASONS = ['spam', 'harassment', 'scam', 'hate', 'sexual', 'minor', 'violence', 'other'];

app.get('/api/blocks', auth, async (req, res) => {
  const rows = await all('SELECT u.id, u.name, b.created_at FROM blocks b JOIN users u ON u.id = b.blocked_id WHERE b.blocker_id = $1 ORDER BY b.created_at DESC', [req.user.id]);
  res.json(rows);
});

app.post('/api/blocks', auth, async (req, res) => {
  const blockedId = parseInt(req.body.user_id, 10);
  if (!blockedId) return res.status(400).json({ error: 'user_id required' });
  if (blockedId === req.user.id) return res.status(400).json({ error: "You can't block yourself" });
  const target = await one('SELECT id FROM users WHERE id = $1', [blockedId]);
  if (!target) return res.status(404).json({ error: 'Member not found' });
  await db.query('INSERT INTO blocks (blocker_id, blocked_id) VALUES ($1, $2) ON CONFLICT (blocker_id, blocked_id) DO NOTHING', [req.user.id, blockedId]);
  res.json({ success: true });
});

app.delete('/api/blocks/:userId', auth, async (req, res) => {
  await db.query('DELETE FROM blocks WHERE blocker_id = $1 AND blocked_id = $2', [req.user.id, parseInt(req.params.userId, 10) || 0]);
  res.json({ success: true });
});

app.post('/api/reports', auth, async (req, res) => {
  const targetType = sanitizeStr(req.body.target_type, 20);
  const targetId = parseInt(req.body.target_id, 10);
  const reason = sanitizeStr(req.body.reason, 20);
  const details = sanitizeStr(req.body.details, MAX_CONTENT);
  if (!REPORT_TABLES.has(targetType) || !targetId) return res.status(400).json({ error: 'target_type and target_id required' });
  if (!REPORT_REASONS.includes(reason)) return res.status(400).json({ error: 'Pick a reason for the report' });
  const target = await one(`SELECT id FROM ${REPORT_TABLES.get(targetType)} WHERE id = $1`, [targetId]);
  if (!target) return res.status(404).json({ error: 'That item no longer exists' });
  const created = await one('INSERT INTO reports (reporter_id, target_type, target_id, reason, details) VALUES ($1, $2, $3, $4, $5) RETURNING id', [req.user.id, targetType, targetId, reason, details || null]);
  console.log(`[reports] new report ${created.id}: ${targetType} ${targetId} (${reason})`);
  res.json({ success: true, id: created.id });
});

app.get('/api/admin/reports', auth, adminOnly, async (req, res) => {
  const status = ['open', 'removed', 'dismissed'].includes(req.query.status) ? req.query.status : 'open';
  // Possible-minor reports first, then oldest first.
  const rows = await all(
    "SELECT r.*, u.name AS reporter_name FROM reports r LEFT JOIN users u ON u.id = r.reporter_id WHERE r.status = $1 ORDER BY (r.reason = 'minor') DESC, r.created_at ASC LIMIT 200",
    [status]
  );
  for (const r of rows) {
    const table = REPORT_TABLES.get(r.target_type);
    const col = r.target_type === 'post' ? 'content' : r.target_type === 'user' ? 'name' : 'title';
    const t = await one(`SELECT ${col} AS preview FROM ${table} WHERE id = $1`, [r.target_id]);
    r.preview = t ? t.preview : null;
  }
  res.json(rows);
});

// action: remove (deletes the reported item; for a member, deletes their account) or dismiss.
app.post('/api/admin/reports/:id', auth, adminOnly, async (req, res) => {
  const report = await one('SELECT * FROM reports WHERE id = $1', [parseInt(req.params.id, 10) || 0]);
  if (!report) return res.status(404).json({ error: 'Report not found' });
  const action = req.body.action;
  if (action !== 'remove' && action !== 'dismiss') return res.status(400).json({ error: 'action must be remove or dismiss' });
  if (action === 'remove') {
    if (report.target_type === 'user') await deleteMemberData(report.target_id);
    else await db.query(`DELETE FROM ${REPORT_TABLES.get(report.target_type)} WHERE id = $1`, [report.target_id]);
  }
  await db.query(
    'UPDATE reports SET status = $1, resolved_at = now() WHERE target_type = $2 AND target_id = $3 AND status = $4',
    [action === 'remove' ? 'removed' : 'dismissed', report.target_type, report.target_id, 'open']
  );
  res.json({ success: true });
});

// Everything a member created goes with their account.
async function deleteMemberData(userId) {
  await db.query('DELETE FROM jobs WHERE posted_by = $1', [userId]);
  await db.query('DELETE FROM housing WHERE posted_by = $1', [userId]);
  await db.query('DELETE FROM users WHERE id = $1', [userId]); // posts, check-ins, blocks cascade
}

app.delete('/api/account', auth, async (req, res) => {
  try {
    const user = await one('SELECT id, password_hash FROM users WHERE id = $1', [req.user.id]);
    if (!user) return res.status(404).json({ error: 'Account not found' });
    const ok = typeof req.body?.password === 'string' && await bcrypt.compare(req.body.password, user.password_hash);
    if (!ok) return res.status(403).json({ error: 'Password is incorrect' });
    await deleteMemberData(user.id);
    res.json({ success: true });
  } catch (e) {
    console.error('Delete account error:', e.message);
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
