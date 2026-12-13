// Member safety for Google Play: 18+ and Terms at sign-up, block, report,
// admin review, account deletion and the public legal pages.
delete process.env.DATABASE_URL; // in-memory Postgres (PGlite)
process.env.JWT_SECRET = 'test-secret';
process.env.ADMIN_EMAILS = 'admin@example.com';

import test from 'node:test';
import assert from 'node:assert/strict';

const { default: app } = await import('../server.js');

let server;
let base;
test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      base = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});
test.after(() => server?.close());

async function call(method, path, { token, body } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch { data = text; }
  return { status: res.status, data };
}

let n = 0;
async function member(name, email = `m${++n}-${Date.now()}@example.com`) {
  const r = await call('POST', '/api/auth/register', {
    body: { name, email, password: 'password-123', age_confirmed: true, accepted_terms: true },
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  return { token: r.data.token, id: r.data.user.id, email };
}

test('sign-up requires the 18+ confirmation and accepting the Terms', async () => {
  const base = { name: 'Kid', email: 'kid@example.com', password: 'password-123' };
  let r = await call('POST', '/api/auth/register', { body: { ...base, accepted_terms: true } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /18/);
  r = await call('POST', '/api/auth/register', { body: { ...base, age_confirmed: true } });
  assert.equal(r.status, 400);
  assert.match(r.data.error, /Terms/);
  r = await call('POST', '/api/auth/register', { body: { ...base, age_confirmed: 'yes', accepted_terms: true } });
  assert.equal(r.status, 400, 'only a real true counts');
});

test('blocking hides posts, jobs and housing both ways, and unblock restores them', async () => {
  const a = await member('Alice');
  const b = await member('Bob');
  const post = await call('POST', '/api/community', { token: b.token, body: { content: 'Bob says hi' } });
  const job = await call('POST', '/api/jobs', { token: b.token, body: { title: 'Bob job', company: 'Bob Co' } });
  const home = await call('POST', '/api/housing', { token: b.token, body: { title: 'Bob room' } });
  assert.equal(post.status, 200);

  const has = async (token, path, id) => (await call('GET', path, { token })).data.some((x) => x.id === id);
  assert.ok(await has(a.token, '/api/community', post.data.id));

  assert.equal((await call('POST', '/api/blocks', { token: a.token, body: { user_id: b.id } })).status, 200);
  assert.equal((await call('POST', '/api/blocks', { token: a.token, body: { user_id: b.id } })).status, 200, 'blocking twice is fine');
  assert.ok(!(await has(a.token, '/api/community', post.data.id)));
  assert.ok(!(await has(a.token, '/api/jobs', job.data.id)));
  assert.ok(!(await has(a.token, '/api/housing', home.data.id)));

  const bobPost = await call('POST', '/api/community', { token: a.token, body: { content: 'Alice post' } });
  assert.ok(!(await has(b.token, '/api/community', bobPost.data.id)), 'the blocked member cannot see the blocker either');
  assert.ok(await has(null, '/api/community', post.data.id), 'signed-out visitors still see public posts');

  const list = await call('GET', '/api/blocks', { token: a.token });
  assert.deepEqual(list.data.map((x) => x.id), [b.id]);

  await call('DELETE', `/api/blocks/${b.id}`, { token: a.token });
  assert.ok(await has(a.token, '/api/community', post.data.id));
});

test('you cannot block yourself or a member who does not exist', async () => {
  const a = await member('Solo');
  assert.equal((await call('POST', '/api/blocks', { token: a.token, body: { user_id: a.id } })).status, 400);
  assert.equal((await call('POST', '/api/blocks', { token: a.token, body: { user_id: 999999 } })).status, 404);
  assert.equal((await call('POST', '/api/blocks', { body: { user_id: 1 } })).status, 401);
});

test('reports need a reason and a real target; admins see minor reports first and can remove content', async () => {
  const reporter = await member('Reporter');
  const poster = await member('Poster');
  const admin = await member('Admin', 'admin@example.com');
  const p1 = await call('POST', '/api/community', { token: poster.token, body: { content: 'spammy' } });
  const p2 = await call('POST', '/api/community', { token: poster.token, body: { content: 'worrying' } });

  assert.equal((await call('POST', '/api/reports', { token: reporter.token, body: { target_type: 'post', target_id: p1.data.id } })).status, 400);
  assert.equal((await call('POST', '/api/reports', { token: reporter.token, body: { target_type: 'post', target_id: 999999, reason: 'spam' } })).status, 404);
  assert.equal((await call('POST', '/api/reports', { token: reporter.token, body: { target_type: 'table', target_id: 1, reason: 'spam' } })).status, 400);
  for (const sneaky of ['constructor', '__proto__', 'toString']) {
    assert.equal((await call('POST', '/api/reports', { token: reporter.token, body: { target_type: sneaky, target_id: 1, reason: 'spam' } })).status, 400, sneaky);
  }
  assert.equal((await call('POST', '/api/reports', { body: { target_type: 'post', target_id: p1.data.id, reason: 'spam' } })).status, 401);

  assert.equal((await call('POST', '/api/reports', { token: reporter.token, body: { target_type: 'post', target_id: p1.data.id, reason: 'spam' } })).status, 200);
  const minor = await call('POST', '/api/reports', { token: reporter.token, body: { target_type: 'post', target_id: p2.data.id, reason: 'minor', details: 'says they are 15' } });
  assert.equal(minor.status, 200);

  assert.equal((await call('GET', '/api/admin/reports', { token: reporter.token })).status, 403, 'members cannot read reports');
  const open = await call('GET', '/api/admin/reports', { token: admin.token });
  assert.equal(open.status, 200);
  assert.equal(open.data[0].reason, 'minor');
  assert.equal(open.data[0].preview, 'worrying');

  assert.equal((await call('POST', `/api/admin/reports/${minor.data.id}`, { token: admin.token, body: { action: 'remove' } })).status, 200);
  const posts = await call('GET', '/api/community');
  assert.ok(!posts.data.some((x) => x.id === p2.data.id), 'removed post is gone');
  const after = await call('GET', '/api/admin/reports', { token: admin.token });
  assert.ok(!after.data.some((x) => x.id === minor.data.id));
});

test('login tells the app whether the member is an admin', async () => {
  // admin@example.com joined in the reports test above.
  const r = await call('POST', '/api/auth/login', { body: { email: 'admin@example.com', password: 'password-123' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.user.is_admin, true);
  const m = await member('Plain');
  const plain = await call('POST', '/api/auth/login', { body: { email: m.email, password: 'password-123' } });
  assert.equal(plain.data.user.is_admin, false);
});

test('deleting an account needs the password and removes the member and everything they posted', async () => {
  const m = await member('Leaving');
  const post = await call('POST', '/api/community', { token: m.token, body: { content: 'bye' } });
  const job = await call('POST', '/api/jobs', { token: m.token, body: { title: 'Leaving job', company: 'L Co' } });
  const home = await call('POST', '/api/housing', { token: m.token, body: { title: 'Leaving room' } });
  await call('POST', '/api/rollcall', { token: m.token, body: {} });

  assert.equal((await call('DELETE', '/api/account', { token: m.token, body: { password: 'wrong-password' } })).status, 403);
  assert.equal((await call('DELETE', '/api/account', { token: m.token, body: { password: 'password-123' } })).status, 200);

  const ids = async (path) => (await call('GET', path)).data.map((x) => x.id);
  assert.ok(!(await ids('/api/community')).includes(post.data.id));
  assert.ok(!(await ids('/api/jobs')).includes(job.data.id));
  assert.ok(!(await ids('/api/housing')).includes(home.data.id));
  const login = await call('POST', '/api/auth/login', { body: { email: m.email, password: 'password-123' } });
  assert.equal(login.status, 401);
});

test('legal pages are public and list the support email', async () => {
  for (const path of ['/privacy', '/terms', '/child-safety', '/delete-account']) {
    const res = await fetch(base + path);
    assert.equal(res.status, 200, path);
    const html = await res.text();
    assert.match(html, /michaelhughes2501@gmail\.com/, path);
    assert.doesNotMatch(html, /<div id="page-home"/, `${path} should be its own page, not the app shell`);
  }
});

test('seeded resources are real services, not placeholder 555 numbers', async () => {
  const r = await call('GET', '/api/resources');
  assert.ok(r.data.length >= 6);
  for (const row of r.data) assert.doesNotMatch(row.phone || '', /555-/);
  assert.ok(r.data.some((x) => x.phone === '988'));
});
