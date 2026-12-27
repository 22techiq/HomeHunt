const crypto = require('crypto');
const { Pool } = require('pg');

const DATABASE_URL = process.env.DATABASE_URL;
const JWT_SECRET = process.env.JWT_SECRET;
const RESEND_API_KEY = process.env.RESEND_API_KEY;
const RESEND_FROM = process.env.RESEND_FROM;
const APP_URL = (process.env.APP_URL || '').replace(/\/$/, '');

let pool;
function db() {
  if (!DATABASE_URL) throw new Error('DATABASE_URL is not configured in Vercel.');
  if (!pool) pool = new Pool({
    connectionString: DATABASE_URL,
    max: 5,
    idleTimeoutMillis: 10000,
    connectionTimeoutMillis: 10000,
    statement_timeout: 15000,
    query_timeout: 15000
  });
  return pool;
}
const b64 = v => Buffer.from(v).toString('base64url');
function sign(payload) {
  if (!JWT_SECRET || JWT_SECRET.length < 32) throw new Error('JWT_SECRET must be at least 32 characters.');
  const h = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const p = b64(JSON.stringify(payload));
  const s = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}
function verifyJwt(token) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [h, p, s] = parts;
    const header = JSON.parse(Buffer.from(h, 'base64url').toString());
    if (header.alg !== 'HS256' || header.typ !== 'JWT') return null;
    const expected = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest();
    const actual = Buffer.from(s, 'base64url');
    if (actual.length !== expected.length || !crypto.timingSafeEqual(actual, expected)) return null;
    const data = JSON.parse(Buffer.from(p, 'base64url').toString());
    if (!data.exp || data.exp <= Date.now() / 1000) return null;
    return data;
  } catch { return null; }
}
const clean = (v, n = 2000) => String(v ?? '').trim().slice(0, n);
const validEmail = s => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);
const randomToken = () => crypto.randomBytes(32).toString('hex');
const sha256 = s => crypto.createHash('sha256').update(String(s)).digest('hex');
function passwordHash(password, salt) {
  return new Promise((resolve, reject) => crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (e, k) => e ? reject(e) : resolve(k.toString('hex'))));
}
function passwordValid(p) { return p.length >= 12 && /[A-Z]/.test(p) && /[a-z]/.test(p) && /[0-9]/.test(p); }
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[c])); }
async function sendEmail(to, subject, html) {
  if (!RESEND_API_KEY || !RESEND_FROM) throw new Error('Email service is not configured. Set RESEND_API_KEY and RESEND_FROM in Vercel.');
  const r = await fetch('https://api.resend.com/emails', { method: 'POST', headers: { Authorization: `Bearer ${RESEND_API_KEY}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ from: RESEND_FROM, to: [to], subject, html }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { console.error('Resend error', r.status, j); throw new Error('Email delivery failed. Check your Resend domain and sender configuration.'); }
  return j;
}
function appLink(path) {
  if (!APP_URL || !/^https:\/\//.test(APP_URL)) throw new Error('Set APP_URL to your HTTPS Vercel/custom-domain URL.');
  return APP_URL + path;
}
function issueSession(user) { return sign({ sub: user.id, role: user.role, email: user.email, ver: user.token_version, exp: Math.floor(Date.now() / 1000) + 4 * 60 * 60 }); }
function getBearer(req) { const h = req.headers.authorization || ''; return h.startsWith('Bearer ') ? verifyJwt(h.slice(7)) : null; }
async function requireUser(req) {
  const token = getBearer(req);
  if (!token?.sub) return null;
  const q = await db().query('SELECT id,name,email,phone,role,status,email_verified,token_version FROM users WHERE id=$1', [token.sub]);
  const u = q.rows[0];
  if (!u || u.status !== 'active' || !u.email_verified || Number(u.token_version) !== Number(token.ver)) return null;
  return u;
}
async function rateLimit(key, max, windowSeconds) {
  const keyHash = sha256(key);
  const q = await db().query(`INSERT INTO rate_limits (key_hash, hit_count, expires_at)
    VALUES ($1, 1, NOW() + ($2 * INTERVAL '1 second'))
    ON CONFLICT (key_hash) DO UPDATE SET
      hit_count = CASE WHEN rate_limits.expires_at <= NOW() THEN 1 ELSE rate_limits.hit_count + 1 END,
      expires_at = CASE WHEN rate_limits.expires_at <= NOW() THEN NOW() + ($2 * INTERVAL '1 second') ELSE rate_limits.expires_at END
    RETURNING hit_count`, [keyHash, windowSeconds]);
  if (Number(q.rows[0].hit_count) > max) { const e = new Error('Too many attempts. Please wait and try again later.'); e.status = 429; throw e; }
}
async function audit(event, actorId, details) {
  await db().query('INSERT INTO audit_logs(id,event,actor_id,details) VALUES($1,$2,$3,$4)', [crypto.randomUUID(), event, actorId || 'system', clean(details, 500)]);
}
function publicUser(u) { return { id: String(u.id), name: String(u.name), email: String(u.email), phone: String(u.phone), role: String(u.role) }; }
function sendError(res, error) {
  console.error('HomeHunt API error:', error.stack || error.message || error);
  const status = Number(error.status) || (error.code === '23505' ? 409 : 500);
  let message = error.message || 'Unexpected server error.';
  if (status >= 500) message = 'The server could not complete this request. Please try again later.';
  return res.status(status).json({ error: message });
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' https: data:; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'");
  // Prefer an explicit route supplied by fixed endpoint wrappers. Otherwise
  // accept Vercel catch-all params and fall back to the actual request URL.
  const queryPath = Array.isArray(req.query?.path) ? req.query.path.join('/') : String(req.query?.path || '');
  let urlPath = '';
  try { urlPath = new URL(req.url || '/', `https://${req.headers.host || 'localhost'}`).pathname; } catch {}
  const fromUrl = urlPath.replace(/^\/api(?=\/|$)/, '');
  const rawPath = req.__homehuntPath || queryPath || fromUrl || '';
  const path = '/' + String(rawPath).replace(/^\/+|\/+$/g, '');
  try {
    if (path === '/health' && req.method === 'GET') {
      await db().query('SELECT 1');
      return res.status(200).json({ status: 'ok', backend: 'neon-postgresql' });
    }
    if (path === '/listings' && req.method === 'GET') {
      const q = await db().query(`SELECT id,title,listing_type AS "listingType",property_type AS "propertyType",county,location,price,bedrooms,bathrooms,image_url AS "imageUrl",description,featured FROM listings WHERE status='approved' ORDER BY featured DESC,created_at DESC LIMIT 100`);
      return res.status(200).json({ listings: q.rows });
    }
    if (path === '/auth/register' && req.method === 'POST') {
      const d = req.body || {}, name = clean(d.name, 100), email = clean(d.email, 200).toLowerCase(), phone = clean(d.phone, 30), password = String(d.password || ''), role = d.role;
      if (!name || !validEmail(email) || !phone || !passwordValid(password)) return res.status(400).json({ error: 'Use a valid name, email and phone. Password must be at least 12 characters with uppercase, lowercase and a number.' });
      if (!['seeker', 'agent'].includes(role)) return res.status(400).json({ error: 'Choose a valid account type.' });
      await rateLimit(`register:${email}`, 4, 3600);
      const salt = crypto.randomBytes(16).toString('hex'), passHash = await passwordHash(password, salt), raw = randomToken();
      const q = await db().query(`INSERT INTO users(id,name,email,phone,role,salt,password_hash,status,email_verified,verify_hash,verify_expires)
        VALUES($1,$2,$3,$4,$5,$6,$7,'active',FALSE,$8,NOW()+INTERVAL '30 minutes') RETURNING id`, [crypto.randomUUID(), name, email, phone, role, salt, passHash, sha256(raw)]);
      await audit('user_registered', q.rows[0].id, email);
      const link = appLink('/verify-email.html?token=' + encodeURIComponent(raw));
      await sendEmail(email, 'Verify your HomeHunt email', `<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;color:#152438"><h2>Welcome to HomeHunt</h2><p>Hello ${escapeHtml(name)}, verify your email address to activate your account.</p><p><a href="${escapeHtml(link)}" style="display:inline-block;background:#101c2c;color:white;padding:13px 20px;text-decoration:none;border-radius:6px">Verify email address</a></p><p>This link expires in 30 minutes. If you did not create this account, ignore this message.</p></div>`);
      return res.status(201).json({ message: 'Account created. Check your email for a verification link.' });
    }
    if (path === '/auth/verify' && req.method === 'POST') {
      const t = clean(req.body?.token, 200); if (!t) return res.status(400).json({ error: 'Verification token is required.' });
      await rateLimit(`verify-token:${sha256(t)}`, 8, 900);
      const q = await db().query(`UPDATE users SET email_verified=TRUE,verify_hash=NULL,verify_expires=NULL WHERE verify_hash=$1 AND verify_expires>NOW() RETURNING id,email`, [sha256(t)]);
      if (!q.rowCount) return res.status(400).json({ error: 'Verification link is invalid or expired. Request a new link.' });
      await audit('email_verified', q.rows[0].id, q.rows[0].email);
      return res.status(200).json({ message: 'Email verified. You can now sign in.' });
    }
    if (path === '/auth/resend-verification' && req.method === 'POST') {
      const email = clean(req.body?.email, 200).toLowerCase();
      if (validEmail(email)) {
        await rateLimit(`resend:${email}`, 4, 3600);
        const raw = randomToken();
        const q = await db().query(`UPDATE users SET verify_hash=$1,verify_expires=NOW()+INTERVAL '30 minutes' WHERE email=$2 AND status='active' AND email_verified=FALSE RETURNING id`, [sha256(raw), email]);
        if (q.rowCount) {
          const link = appLink('/verify-email.html?token=' + encodeURIComponent(raw));
          await sendEmail(email, 'Verify your HomeHunt email', `<p>Complete your email verification:</p><p><a href="${escapeHtml(link)}">Verify email</a></p><p>This link expires in 30 minutes.</p>`);
        }
      }
      return res.status(200).json({ message: 'If the account needs verification, an email will be sent.' });
    }
    if (path === '/auth/forgot-password' && req.method === 'POST') {
      const email = clean(req.body?.email, 200).toLowerCase();
      if (validEmail(email)) {
        await rateLimit(`forgot:${email}`, 4, 3600);
        const raw = randomToken();
        const q = await db().query(`UPDATE users SET reset_hash=$1,reset_expires=NOW()+INTERVAL '15 minutes' WHERE email=$2 AND status='active' AND email_verified=TRUE RETURNING id`, [sha256(raw), email]);
        if (q.rowCount) {
          const link = appLink('/reset-password.html?token=' + encodeURIComponent(raw));
          await sendEmail(email, 'Reset your HomeHunt password', `<div style="font-family:Arial,sans-serif"><h2>Password reset</h2><p>We received a request to reset your HomeHunt password.</p><p><a href="${escapeHtml(link)}">Reset password</a></p><p>This single-use link expires in 15 minutes. If you did not request this, ignore this email.</p></div>`);
        }
      }
      return res.status(200).json({ message: 'If an account exists for that email, password reset instructions will be sent.' });
    }
    if (path === '/auth/reset-password' && req.method === 'POST') {
      const t = clean(req.body?.token, 200), password = String(req.body?.password || '');
      if (!t) return res.status(400).json({ error: 'Reset token is required.' });
      if (!passwordValid(password)) return res.status(400).json({ error: 'Password must be at least 12 characters with uppercase, lowercase and a number.' });
      await rateLimit(`reset-token:${sha256(t)}`, 8, 900);
      const salt = crypto.randomBytes(16).toString('hex'), ph = await passwordHash(password, salt);
      const q = await db().query(`UPDATE users SET salt=$1,password_hash=$2,reset_hash=NULL,reset_expires=NULL,password_changed_at=NOW(),token_version=token_version+1 WHERE reset_hash=$3 AND reset_expires>NOW() RETURNING id,email`, [salt, ph, sha256(t)]);
      if (!q.rowCount) return res.status(400).json({ error: 'Password reset link is invalid or expired. Request another link.' });
      await audit('password_reset', q.rows[0].id, q.rows[0].email);
      return res.status(200).json({ message: 'Password updated. Please sign in again.' });
    }
    if (path === '/auth/login' && req.method === 'POST') {
      const email = clean(req.body?.email, 200).toLowerCase(), password = String(req.body?.password || '');
      if (!validEmail(email) || !password) return res.status(400).json({ error: 'Enter your email and password.' });
      await rateLimit(`login:${email}`, 8, 900);
      const q = await db().query('SELECT * FROM users WHERE email=$1 LIMIT 1', [email]);
      const u = q.rows[0];
      if (!u || u.status !== 'active') return res.status(401).json({ error: 'Incorrect email or password.' });
      const calculated = await passwordHash(password, String(u.salt));
      const a = Buffer.from(calculated, 'hex'), b = Buffer.from(String(u.password_hash), 'hex');
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Incorrect email or password.' });
      if (!u.email_verified) return res.status(403).json({ error: 'Verify your email before signing in. Check your inbox or request a new link.' });
      const user = publicUser(u);
      return res.status(200).json({ user, token: issueSession(u) });
    }
    if (path === '/auth/me' && req.method === 'GET') {
      const u = await requireUser(req);
      if (!u) return res.status(401).json({ error: 'Your session has expired. Please sign in again.' });
      return res.status(200).json({ user: publicUser(u) });
    }
    if (path === '/listings' && req.method === 'POST') {
      const u = await requireUser(req);
      if (!u) return res.status(401).json({ error: 'Please sign in again.' });
      if (!['agent', 'admin'].includes(u.role)) return res.status(403).json({ error: 'Only landlord and agent accounts can publish properties.' });
      const d = req.body || {}, title = clean(d.title, 150), county = clean(d.county, 100), location = clean(d.location, 150), description = clean(d.description, 5000), listingType = d.listingType;
      const price = Number(d.price), bedrooms = Number(d.bedrooms || 0), bathrooms = Number(d.bathrooms || 0);
      if (!title || !county || !location || !description || !Number.isFinite(price) || price <= 0 || !['rent', 'sale'].includes(listingType) || !Number.isInteger(bedrooms) || bedrooms < 0 || !Number.isInteger(bathrooms) || bathrooms < 0) return res.status(400).json({ error: 'Complete all required property details with a valid price.' });
      const id = crypto.randomUUID();
      await db().query(`INSERT INTO listings(id,owner_id,title,listing_type,property_type,county,location,price,bedrooms,bathrooms,image_url,description,contact_phone,status,featured)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'pending',FALSE)`, [id, u.id, title, listingType, clean(d.propertyType, 80), county, location, price, bedrooms, bathrooms, clean(d.imageUrl, 2000), description, clean(d.contactPhone, 30) || u.phone]);
      await audit('listing_submitted', u.id, id);
      return res.status(201).json({ listing: { id, status: 'pending' } });
    }
    if (path === '/enquiries' && req.method === 'POST') {
      const u = await requireUser(req);
      if (!u) return res.status(401).json({ error: 'Please sign in again.' });
      const propertyId = clean(req.body?.propertyId, 100), message = clean(req.body?.message, 1000);
      if (!propertyId) return res.status(400).json({ error: 'Property reference is required.' });
      const exists = await db().query("SELECT id FROM listings WHERE id=$1 AND status='approved'", [propertyId]);
      if (!exists.rowCount) return res.status(404).json({ error: 'This property is no longer available.' });
      const id = crypto.randomUUID();
      await db().query("INSERT INTO enquiries(id,property_id,user_id,message,status) VALUES($1,$2,$3,$4,'new')", [id, propertyId, u.id, message]);
      await audit('enquiry_created', u.id, id);
      return res.status(201).json({ enquiry: { id, status: 'new' } });
    }
    return res.status(404).json({ error: 'API route not found.' });
  } catch (error) { return sendError(res, error); }
};
