// ==================== STATE ====================
// Same-origin by default. The Android app loads the hosted site, so this stays ''.
const API = '';
let token = localStorage.getItem('ra_token');
let currentUser = JSON.parse(localStorage.getItem('ra_user') || 'null');
let allResources = [];
let allJobs = [];
let allHousing = [];
let resourceFilter = 'all';
let apiOnline = true;

// ==================== API HELPERS ====================
async function apiFetch(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (token) headers['Authorization'] = 'Bearer ' + token;
  try {
    const res = await fetch(API + path, { ...options, headers });
    if (res.status === 401) { logout(); return null; }
    const data = await res.json();
    apiOnline = true;
    return { ok: res.ok, status: res.status, data };
  } catch {
    apiOnline = false;
    return null;
  }
}

// ==================== AUTH ====================
function setAuthMode(mode) {
  document.getElementById('login-form').style.display = mode === 'login' ? '' : 'none';
  document.getElementById('register-form').style.display = mode === 'register' ? '' : 'none';
}

async function doLogin() {
  const email = document.getElementById('login-email').value.trim();
  const password = document.getElementById('login-password').value;
  if (!email || !password) return showToast('Fill in all fields', 'error');
  const r = await apiFetch('/api/auth/login', { method:'POST', body: JSON.stringify({email, password}) });
  if (r && r.ok) {
    token = r.data.token;
    currentUser = r.data.user;
    localStorage.setItem('ra_token', token);
    localStorage.setItem('ra_user', JSON.stringify(currentUser));
    closeModal('auth-modal');
    updateAuthUI();
    showToast('Welcome back, ' + currentUser.name + '! ✓', 'success');
    loadRollCall();
  } else {
    showToast((r && r.data && r.data.error) || 'Login failed', 'error');
  }
}

async function doRegister() {
  const name = document.getElementById('reg-name').value.trim();
  const email = document.getElementById('reg-email').value.trim();
  const password = document.getElementById('reg-password').value;
  const ageConfirmed = !!document.getElementById('reg-age').checked;
  const acceptedTerms = !!document.getElementById('reg-terms').checked;
  if (!name || !email || !password) return showToast('Name, email, and password required', 'error');
  if (password.length < 8) return showToast('Password must be 8+ characters', 'error');
  if (!ageConfirmed) return showToast('You must be 18 or older to join', 'error');
  if (!acceptedTerms) return showToast('Please accept the Terms and Privacy Policy', 'error');
  const r = await apiFetch('/api/auth/register', { method:'POST', body: JSON.stringify({name, email, password, age_confirmed: true, accepted_terms: true}) });
  if (r && r.ok) {
    token = r.data.token;
    currentUser = r.data.user;
    localStorage.setItem('ra_token', token);
    localStorage.setItem('ra_user', JSON.stringify(currentUser));
    closeModal('auth-modal');
    updateAuthUI();
    showToast('Welcome to ReentryApp! ✓', 'success');
    loadRollCall();
  } else {
    showToast((r && r.data && r.data.error) || 'Registration failed', 'error');
  }
}

function logout() {
  token = null;
  currentUser = null;
  localStorage.removeItem('ra_token');
  localStorage.removeItem('ra_user');
  updateAuthUI();
  showToast('Logged out');
}

function updateAuthUI() {
  const loggedIn = !!currentUser;
  document.getElementById('btn-login').style.display = loggedIn ? 'none' : '';
  document.getElementById('btn-register').style.display = loggedIn ? 'none' : '';
  document.getElementById('btn-logout').style.display = loggedIn ? '' : 'none';
  document.getElementById('user-greeting').style.display = loggedIn ? '' : 'none';
  document.getElementById('tab-profile').style.display = loggedIn ? '' : 'none';
  if (loggedIn) {
    document.getElementById('user-greeting').textContent = 'Hi, ' + currentUser.name;
    updateProfilePage();
  }
}

function requireAuth(cb) {
  if (currentUser) { cb(); } else { openModal('auth-modal'); setAuthMode('register'); }
}

// ==================== TABS ====================
function showTab(name) {
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  document.querySelectorAll('.nav-tab').forEach(t => t.classList.remove('active'));
  const page = document.getElementById('page-' + name);
  if (page) page.classList.add('active');
  document.querySelectorAll('.nav-tab').forEach(t => {
    if (t.textContent.toLowerCase().includes(name) || t.dataset.tab === name) {
      t.classList.add('active');
    }
  });
  if (name === 'resources') loadResources();
  if (name === 'jobs') loadJobs();
  if (name === 'housing') loadHousing();
  if (name === 'community') loadCommunity();
  if (name === 'rollcall') loadRollCall();
  if (name === 'profile' && currentUser) updateProfilePage();
}

// ==================== RESOURCES ====================
async function loadResources() {
  const r = await apiFetch('/api/resources');
  if (!r || !r.ok) return showLoadError('resources-list', 'resources');
  allResources = r.data;
  renderResources();
}

function setResourceFilter(cat, btn) {
  resourceFilter = cat;
  document.querySelectorAll('.filter-chip').forEach(c => c.classList.remove('active'));
  btn.classList.add('active');
  renderResources();
}

function filterResources() { renderResources(); }

function renderResources() {
  const search = (document.getElementById('resource-search')?.value || '').toLowerCase();
  let list = allResources;
  if (resourceFilter !== 'all') list = list.filter(r => r.category === resourceFilter);
  if (search) list = list.filter(r => (r.title+r.description+r.category+r.city).toLowerCase().includes(search));
  document.getElementById('resource-count').textContent = list.length + ' resource' + (list.length !== 1 ? 's' : '');
  if (!list.length) {
    document.getElementById('resources-list').innerHTML = '<div class="empty-state"><div class="icon">&#128203;</div><p>No resources found.</p></div>';
    return;
  }
  const catColors = { Legal:'badge-blue', Housing:'badge-purple', Employment:'badge-green', 'Mental Health':'badge-yellow', Food:'badge-green', Education:'badge-blue' };
  document.getElementById('resources-list').innerHTML = '<div class="cards-grid">' + list.map(r => `
    <div class="card">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:0.5rem;margin-bottom:0.5rem;">
        <div class="card-title">${esc(r.title)}</div>
        <span class="badge ${catColors[r.category]||'badge-purple'}">${esc(r.category)}</span>
      </div>
      <div class="card-meta">${r.city?'&#128205; '+esc(r.city):''}${r.phone?' | &#128222; '+esc(r.phone):''}</div>
      <div class="card-desc">${esc(r.description)}</div>
      ${safeUrl(r.website)?`<a href="${esc(safeUrl(r.website))}" target="_blank" rel="noopener" style="display:inline-block;margin-top:0.75rem;font-size:0.8rem;color:var(--accent);">Visit Website &#8599;</a>`:''}
    </div>`).join('') + '</div>';
}

// ==================== JOBS ====================
async function loadJobs() {
  const r = await apiFetch('/api/jobs');
  if (!r || !r.ok) return showLoadError('jobs-list', 'jobs');
  allJobs = r.data;
  renderJobs();
}

function filterJobs() { renderJobs(); }

function renderJobs() {
  const search = (document.getElementById('job-search')?.value || '').toLowerCase();
  let list = search ? allJobs.filter(j => (j.title+j.company+j.location+j.description).toLowerCase().includes(search)) : allJobs;
  if (!list.length) {
    document.getElementById('jobs-list').innerHTML = '<div class="empty-state"><div class="icon">&#128188;</div><p>No jobs found. Be the first to post one!</p></div>';
    return;
  }
  document.getElementById('jobs-list').innerHTML = list.map(j => `
    <div class="card">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;">
        <div>
          <div class="card-title">${esc(j.title)}</div>
          <div class="card-meta">
            &#127970; ${esc(j.company||'')}
            ${j.location?' &bull; &#128205; '+esc(j.location):''}
            ${j.salary?' &bull; &#128176; '+esc(j.salary):''}
          </div>
        </div>
        <span class="badge badge-green">${esc(j.type||'Full-time')}</span>
      </div>
      <div class="card-desc" style="margin-top:0.5rem;">${esc(j.description||'')}</div>
      <div style="margin-top:0.75rem;font-size:0.78rem;color:var(--muted);">${timeAgo(j.created_at || j.posted_at)}</div>
      ${itemActions('job', j.id, j.posted_by)}
    </div>`).join('');
}

async function submitJob() {
  const title = document.getElementById('job-title').value.trim();
  const company = document.getElementById('job-company').value.trim();
  if (!title || !company) return showToast('Title and company required', 'error');
  const body = {
    title, company,
    location: document.getElementById('job-location').value.trim(),
    salary: document.getElementById('job-salary').value.trim(),
    description: document.getElementById('job-desc').value.trim(),
    type: document.getElementById('job-type').value,
  };
  const r = await apiFetch('/api/jobs', { method:'POST', body: JSON.stringify(body) });
  if (r && r.ok) {
    closeModal('job-modal');
    clearFields(['job-title','job-company','job-location','job-salary','job-desc']);
    showToast('Job posted! ✓', 'success');
    loadJobs();
  } else { showToast('Failed to post job', 'error'); }
}

// ==================== HOUSING ====================
async function loadHousing() {
  const r = await apiFetch('/api/housing');
  if (!r || !r.ok) return showLoadError('housing-list', 'housing');
  allHousing = r.data;
  renderHousing();
}

function filterHousing() { renderHousing(); }

function renderHousing() {
  const search = (document.getElementById('housing-search')?.value || '').toLowerCase();
  let list = search ? allHousing.filter(h => (h.title+(h.city||h.location||'')+h.description).toLowerCase().includes(search)) : allHousing;
  if (!list.length) {
    document.getElementById('housing-list').innerHTML = '<div class="empty-state"><div class="icon">&#127968;</div><p>No housing listed. Add yours!</p></div>';
    return;
  }
  document.getElementById('housing-list').innerHTML = list.map(h => `
    <div class="card">
      <div style="display:flex;align-items:flex-start;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;">
        <div>
          <div class="card-title">${esc(h.title)}</div>
          <div class="card-meta">
            &#128205; ${esc(h.city||h.location||'')}
            ${h.rent?' &bull; &#128176; '+esc(h.rent):''}
            ${h.bedrooms?' &bull; &#127968; '+esc(h.bedrooms)+' bed':''}
          </div>
        </div>
        <span class="badge badge-purple">Available</span>
      </div>
      <div class="card-desc" style="margin-top:0.5rem;">${esc(h.description||'')}</div>
      <div style="margin-top:0.75rem;font-size:0.78rem;color:var(--muted);">${timeAgo(h.created_at || h.posted_at)}</div>
      ${itemActions('housing', h.id, h.posted_by)}
    </div>`).join('');
}

async function submitHousing() {
  const title = document.getElementById('h-title').value.trim();
  const location = document.getElementById('h-location').value.trim();
  if (!title || !location) return showToast('Title and location required', 'error');
  const body = {
    title, city: location,
    rent: document.getElementById('h-rent').value.trim(),
    bedrooms: document.getElementById('h-bedrooms').value,
    description: document.getElementById('h-desc').value.trim(),
  };
  const r = await apiFetch('/api/housing', { method:'POST', body: JSON.stringify(body) });
  if (r && r.ok) {
    closeModal('housing-modal');
    clearFields(['h-title','h-location','h-rent','h-desc']);
    showToast('Housing listed! ✓', 'success');
    loadHousing();
  } else { showToast('Failed to list housing', 'error'); }
}

// ==================== COMMUNITY ====================
async function loadCommunity() {
  const r = await apiFetch('/api/community');
  if (!r || !r.ok) return showLoadError('community-list', 'posts');
  const posts = r.data;
  if (!posts.length) {
    document.getElementById('community-list').innerHTML = `
      <div class="empty-state">
        <div class="icon">&#128101;</div>
        <p>No posts yet. Be the first to share!</p>
        <button type="button" class="btn btn-primary" style="margin-top:1rem" data-action data-require-auth data-open="post-modal">Share Your Story</button>
      </div>`;
    return;
  }
  document.getElementById('community-list').innerHTML = posts.map(p => `
    <div class="post-card">
      <div class="post-header">
        <div class="post-avatar">${esc((p.username||'A').charAt(0).toUpperCase())}</div>
        <div>
          <div class="post-author">${esc(p.username||'Anonymous')}</div>
          <div class="post-time">${timeAgo(p.created_at)}</div>
        </div>
      </div>
      <div class="post-content">${esc(p.content)}</div>
      ${itemActions('post', p.id, p.user_id)}
    </div>`).join('');
}

async function submitPost() {
  const content = document.getElementById('post-content').value.trim();
  if (!content) return showToast('Write something first', 'error');
  const r = await apiFetch('/api/community', { method:'POST', body: JSON.stringify({content}) });
  if (r && r.ok) {
    closeModal('post-modal');
    document.getElementById('post-content').value = '';
    showToast('Posted! ✓', 'success');
    loadCommunity();
  } else { showToast('Failed to post', 'error'); }
}

// ==================== ROLL CALL ====================
async function loadRollCall() {
  const today = new Date();
  document.getElementById('today-date').textContent = today.toLocaleDateString('en-US', { weekday:'long', year:'numeric', month:'long', day:'numeric' });
  if (!currentUser) {
    document.getElementById('checkin-btn').textContent = 'Sign In to Check In';
    document.getElementById('checkin-btn').onclick = () => { openModal('auth-modal'); setAuthMode('login'); };
    document.getElementById('checkin-history').innerHTML = '<div style="padding:1.5rem;text-align:center;color:var(--muted);">Sign in to view your history</div>';
    return;
  }
  const r = await apiFetch('/api/rollcall');
  if (!r || !r.ok) {
    document.getElementById('checkin-history').innerHTML = '<div style="padding:1.5rem;text-align:center;color:var(--muted);">Could not load history</div>';
    return;
  }
  const records = r.data;
  const todayStr = new Date().toISOString().split('T')[0];
  const checkedToday = records.some(rec => rec.check_in_date === todayStr);
  const btn = document.getElementById('checkin-btn');
  if (checkedToday) {
    btn.textContent = '✓ Checked In Today';
    btn.disabled = true;
    btn.style.opacity = '0.6';
  } else {
    btn.textContent = 'Check In Today';
    btn.disabled = false;
    btn.style.opacity = '1';
    btn.onclick = doCheckIn;
  }
  const streak = calcStreak(records);
  document.getElementById('streak-info').textContent = streak > 0 ? '🔥 ' + streak + '-day streak!' : '';
  document.getElementById('pstat-streak').textContent = streak;
  document.getElementById('pstat-checkins').textContent = records.length;
  if (!records.length) {
    document.getElementById('checkin-history').innerHTML = '<div style="padding:1.5rem;text-align:center;color:var(--muted);">No check-ins yet. Start today!</div>';
    return;
  }
  document.getElementById('checkin-history').innerHTML = records.slice(0,14).map(rec => `
    <div class="checkin-row">
      <span>${new Date(rec.check_in_date+'T12:00:00').toLocaleDateString('en-US',{weekday:'short',month:'short',day:'numeric'})}</span>
      <span class="badge badge-green">&#10003; Checked In</span>
    </div>`).join('');
}

async function doCheckIn() {
  if (!currentUser) { openModal('auth-modal'); return; }
  const r = await apiFetch('/api/rollcall', { method:'POST', body: JSON.stringify({}) });
  if (r && r.ok) {
    showToast('Checked in! Keep it up ✓', 'success');
    loadRollCall();
  } else if (r && r.status === 409) {
    showToast('Already checked in today!', 'error');
  } else {
    showToast('Check-in failed', 'error');
  }
}

function calcStreak(records) {
  if (!records.length) return 0;
  const sorted = [...records].sort((a,b) => b.check_in_date.localeCompare(a.check_in_date));
  const today = new Date().toISOString().split('T')[0];
  let streak = 0;
  let current = today;
  for (const rec of sorted) {
    if (rec.check_in_date === current) {
      streak++;
      const d = new Date(current + 'T12:00:00');
      d.setDate(d.getDate() - 1);
      current = d.toISOString().split('T')[0];
    } else { break; }
  }
  return streak;
}

// ==================== SAFETY: REPORT, BLOCK, DELETE ====================
let reportTarget = null;

// Report (and Block, for someone else's item) links under a post or listing.
function itemActions(type, id, ownerId) {
  if (!id) return '';
  const mine = currentUser && ownerId && Number(ownerId) === Number(currentUser.id);
  if (mine) return '';
  let html = `<div class="item-actions"><button type="button" class="link-btn" data-action data-report-type="${esc(type)}" data-report-id="${esc(String(id))}">Report</button>`;
  if (ownerId) html += `<button type="button" class="link-btn" data-action data-block-user="${esc(String(ownerId))}">Block member</button>`;
  return html + '</div>';
}

function openReport(type, id) {
  requireAuth(() => {
    reportTarget = { type, id: Number(id) };
    document.getElementById('report-reason').value = '';
    document.getElementById('report-details').value = '';
    openModal('report-modal');
  });
}

async function submitReport() {
  if (!reportTarget) return;
  const reason = document.getElementById('report-reason').value;
  if (!reason) return showToast('Choose a reason', 'error');
  const r = await apiFetch('/api/reports', { method:'POST', body: JSON.stringify({
    target_type: reportTarget.type, target_id: reportTarget.id, reason,
    details: document.getElementById('report-details').value.trim(),
  }) });
  if (r && r.ok) {
    closeModal('report-modal');
    reportTarget = null;
    showToast('Thanks. We will review your report.', 'success');
  } else { showToast((r && r.data && r.data.error) || 'Could not send report', 'error'); }
}

async function blockUser(userId) {
  requireAuth(async () => {
    const r = await apiFetch('/api/blocks', { method:'POST', body: JSON.stringify({ user_id: Number(userId) }) });
    if (r && r.ok) {
      showToast('Member blocked. You won\'t see their posts or listings.', 'success');
      loadCommunity(); loadJobs(); loadHousing();
    } else { showToast((r && r.data && r.data.error) || 'Could not block member', 'error'); }
  });
}

async function unblockUser(userId) {
  const r = await apiFetch('/api/blocks/' + encodeURIComponent(userId), { method:'DELETE' });
  if (r && r.ok) { showToast('Member unblocked', 'success'); loadBlocked(); }
}

async function loadBlocked() {
  const box = document.getElementById('blocked-list');
  if (!currentUser) { box.innerHTML = ''; return; }
  const r = await apiFetch('/api/blocks');
  const rows = (r && r.ok) ? r.data : [];
  box.innerHTML = rows.length
    ? rows.map(b => `<div class="blocked-row"><span>${esc(b.name)}</span><button type="button" class="link-btn" data-action data-unblock-user="${esc(String(b.id))}">Unblock</button></div>`).join('')
    : '<p style="color:var(--muted);font-size:0.85rem;">You haven\'t blocked anyone.</p>';
}

async function deleteAccount() {
  const password = document.getElementById('delete-password').value;
  if (!password) return showToast('Enter your password', 'error');
  const r = await apiFetch('/api/account', { method:'DELETE', body: JSON.stringify({ password }) });
  if (r && r.ok) {
    document.getElementById('delete-password').value = '';
    closeModal('delete-modal');
    logout();
    showTab('home');
    showToast('Your account and data were deleted.', 'success');
  } else { showToast((r && r.data && r.data.error) || 'Could not delete account', 'error'); }
}

async function loadAdminReports() {
  const card = document.getElementById('admin-reports-card');
  if (!currentUser || !currentUser.is_admin) { card.style.display = 'none'; return; }
  card.style.display = '';
  const r = await apiFetch('/api/admin/reports');
  const rows = (r && r.ok) ? r.data : [];
  document.getElementById('admin-reports').innerHTML = rows.length
    ? rows.map(rep => `<div class="report-row"><span><strong>${esc(rep.reason)}</strong> · ${esc(rep.target_type)}: ${esc(rep.preview || '(already removed)')}${rep.details ? ' · ' + esc(rep.details) : ''}</span>
        <span style="white-space:nowrap"><button type="button" class="link-btn" data-action data-resolve-report="${esc(String(rep.id))}" data-resolve-action="remove">Remove</button>
        <button type="button" class="link-btn" data-action data-resolve-report="${esc(String(rep.id))}" data-resolve-action="dismiss">Dismiss</button></span></div>`).join('')
    : '<p style="color:var(--muted);font-size:0.85rem;">No open reports.</p>';
}

async function resolveReport(id, action) {
  const r = await apiFetch('/api/admin/reports/' + encodeURIComponent(id), { method:'POST', body: JSON.stringify({ action }) });
  if (r && r.ok) { showToast(action === 'remove' ? 'Removed' : 'Dismissed', 'success'); loadAdminReports(); }
  else { showToast('Could not update report', 'error'); }
}

function showLoadError(listId, what) {
  document.getElementById(listId).innerHTML = `<div class="empty-state"><div class="icon">&#9888;</div><p>Couldn't load ${esc(what)}. Check your connection and try again.</p></div>`;
}

// ==================== PROFILE ====================
function updateProfilePage() {
  if (!currentUser) return;
  loadBlocked();
  loadAdminReports();
  document.getElementById('profile-initial').textContent = currentUser.name.charAt(0).toUpperCase();
  document.getElementById('profile-name').textContent = currentUser.name;
  document.getElementById('profile-email').textContent = currentUser.email || '';
  const joined = currentUser.created_at ? new Date(currentUser.created_at).toLocaleDateString('en-US', {month:'long', year:'numeric'}) : 'Today';
  document.getElementById('profile-joined').textContent = joined;
}

// ==================== UTILS ====================
// Only allow http(s) links in rendered hrefs. Bare domains such as
// "reentrycouncil.org" (how the server seeds resources) get https://;
// any other scheme (javascript:, data:, ...) is dropped so a stored URL
// can't become script.
function safeUrl(url) {
  const s = String(url || '').trim();
  if (/^https?:\/\/[^\s]+$/i.test(s)) return s;
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}(\/[^\s]*)?$/i.test(s)) return 'https://' + s;
  return '';
}

function esc(str) {
  if (!str) return '';
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;');
}

function timeAgo(dateStr) {
  if (!dateStr) return '';
  const d = new Date(dateStr);
  const diff = Date.now() - d.getTime();
  const mins = Math.floor(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return mins + 'm ago';
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return hrs + 'h ago';
  const days = Math.floor(hrs / 24);
  if (days < 30) return days + 'd ago';
  return d.toLocaleDateString();
}

function clearFields(ids) { ids.forEach(id => { const el = document.getElementById(id); if(el) el.value = ''; }); }

// ==================== MODALS ====================
function openModal(id) { document.getElementById(id).classList.add('open'); }
function closeModal(id) { document.getElementById(id).classList.remove('open'); }
document.querySelectorAll('.modal-overlay').forEach(m => {
  m.addEventListener('click', e => { if (e.target === m) m.classList.remove('open'); });
});

// ==================== TOAST ====================
let toastTimer;
function showToast(msg, type='') {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'show' + (type ? ' ' + type : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.className = '', 3000);
}

// ==================== INIT ====================
document.getElementById('today-date').textContent = new Date().toLocaleDateString('en-US', { weekday:'long', year:'numeric', month:'long', day:'numeric' });
updateAuthUI();
loadResources();

// ==================== EVENT WIRING ====================
// Handlers are bound here instead of inline on*="" attributes so the CSP can
// keep helmet's defaults (script-src 'self', script-src-attr 'none').
const ACTION_CALLS = { submitPost, submitJob, submitHousing, logout, doRegister, doLogin, doCheckIn, submitReport, deleteAccount };
const INPUT_HANDLERS = { filterResources, filterJobs, filterHousing };

function runAction(el) {
  const d = el.dataset;
  if (d.tab) return showTab(d.tab);
  if (d.close) return closeModal(d.close);
  if (d.resourceFilter) return setResourceFilter(d.resourceFilter, el);
  if (d.reportType) return openReport(d.reportType, d.reportId);
  if (d.blockUser) return blockUser(d.blockUser);
  if (d.unblockUser) return unblockUser(d.unblockUser);
  if (d.resolveReport) return resolveReport(d.resolveReport, d.resolveAction);
  if (d.open) {
    const go = () => { openModal(d.open); if (d.authMode) setAuthMode(d.authMode); };
    return 'requireAuth' in d ? requireAuth(go) : go();
  }
  if (d.authMode) return setAuthMode(d.authMode);
  if (d.call && ACTION_CALLS[d.call]) return ACTION_CALLS[d.call]();
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-action]');
  if (el) runAction(el);
});
document.addEventListener('input', (e) => {
  const el = e.target.closest('[data-input]');
  if (el && INPUT_HANDLERS[el.dataset.input]) INPUT_HANDLERS[el.dataset.input]();
});
