// Admin login. One account. The password is stored only as a salted scrypt hash.
// Sessions are signed cookies (HMAC), so they also work on Vercel where nothing is kept in memory.
//
// Where the account comes from:
//   live (Vercel): environment variables ADMIN_USER, ADMIN_PASS_HASH, SESSION_SECRET
//   local:         seo-admin/auth.json (created by: node seo-admin/set-login.mjs admin <password>)
import crypto from 'node:crypto';

export const COOKIE = 'seo_admin_session';
const SESSION_S = 8 * 60 * 60; // 8 hours
const failures = { count: 0, lockedUntil: 0 }; // per server instance

export function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(String(password), Buffer.from(salt, 'hex'), 64, { N: 16384, r: 8, p: 1 }).toString('hex');
  return { salt, hash, packed: `scrypt:${salt}:${hash}` };
}

export function validateNew(username, password) {
  if (typeof username !== 'string' || !/^[A-Za-z0-9._@-]{3,40}$/.test(username)) throw new Error('Username: 3–40 letters, numbers, . _ @ or -');
  if (typeof password !== 'string' || password.length < 10) throw new Error('Password must be at least 10 characters');
}

/** Account from Vercel environment variables, or null if not configured. */
export function envAccount(env = process.env) {
  if (!env.ADMIN_USER || !env.ADMIN_PASS_HASH || !env.SESSION_SECRET) return null;
  const [, salt, hash] = String(env.ADMIN_PASS_HASH).split(':');
  if (!salt || !hash) throw new Error('ADMIN_PASS_HASH has the wrong format');
  return { username: env.ADMIN_USER, salt, hash, secret: env.SESSION_SECRET, canChange: false };
}

const b64u = (s) => Buffer.from(s).toString('base64url');
const sign = (secret, data) => crypto.createHmac('sha256', secret).update(data).digest('base64url');

export function checkLogin(acct, username, password) {
  const now = Date.now();
  if (failures.lockedUntil > now) throw new Error(`Too many attempts. Try again in ${Math.ceil((failures.lockedUntil - now) / 1000)} seconds.`);
  if (!acct) throw new Error('No admin login is set up yet');
  const okUser = typeof username === 'string' && username.toLowerCase() === acct.username.toLowerCase();
  const given = Buffer.from(hashPassword(String(password || ''), acct.salt).hash, 'hex');
  const okPass = crypto.timingSafeEqual(given, Buffer.from(acct.hash, 'hex'));
  if (!okUser || !okPass) {
    failures.count++;
    if (failures.count >= 5) { failures.lockedUntil = now + 60_000; failures.count = 0; }
    throw new Error('Wrong username or password');
  }
  failures.count = 0;
  return acct.username;
}

/** Signed session token. It names the password version, so changing the password logs everyone out. */
export function createToken(acct) {
  const payload = b64u(JSON.stringify({ u: acct.username, exp: Math.floor(Date.now() / 1000) + SESSION_S, v: acct.hash.slice(0, 16) }));
  return `${payload}.${sign(acct.secret, payload)}`;
}

export function sessionUser(acct, cookieHeader) {
  if (!acct) return null;
  const m = new RegExp(`(?:^|;\\s*)${COOKIE}=([A-Za-z0-9_\\-]+\\.[A-Za-z0-9_\\-]+)`).exec(cookieHeader || '');
  if (!m) return null;
  const [payload, sig] = m[1].split('.');
  const expected = sign(acct.secret, payload);
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const p = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (p.exp < Date.now() / 1000 || p.v !== acct.hash.slice(0, 16) || p.u !== acct.username) return null;
    return p.u;
  } catch { return null; }
}

export const sessionCookie = (token, secure) => `${COOKIE}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_S}${secure ? '; Secure' : ''}`;
export const clearCookie = (secure) => `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? '; Secure' : ''}`;
