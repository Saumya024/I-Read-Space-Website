// Local SEO admin (same panel as the live /admin, but edits the files on this computer).
// Run:  node seo-admin/server.mjs   then open http://localhost:4000/admin/
// Listens on 127.0.0.1 only. Node built-ins only, no npm install needed.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { handle } from '../api/_seo/router.mjs';
import { FsStore } from '../api/_seo/store.mjs';
import { hashPassword } from '../api/_seo/auth.mjs';

const ADMIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const SITE_ROOT = path.resolve(ADMIN_DIR, '..');
const UI_DIR = path.join(SITE_ROOT, 'admin');
const AUTH_FILE = path.join(ADMIN_DIR, 'auth.json');
const PORT = Number(process.env.SEO_ADMIN_PORT || 4000);
const ALLOWED_HOSTS = new Set([`localhost:${PORT}`, `127.0.0.1:${PORT}`]);
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };
const store = new FsStore(SITE_ROOT);

function localAccount() {
  let a;
  try { a = JSON.parse(fs.readFileSync(AUTH_FILE, 'utf8')); } catch { return null; }
  if (!a.secret) { a.secret = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(AUTH_FILE, JSON.stringify(a, null, 2)); }
  return { username: a.username, salt: a.salt, hash: a.hash, secret: a.secret, canChange: true };
}

function changePassword(username, password) {
  const h = hashPassword(password);
  const a = { username, salt: h.salt, hash: h.hash, secret: crypto.randomBytes(32).toString('hex'), updated: new Date().toISOString() };
  fs.writeFileSync(AUTH_FILE, JSON.stringify(a, null, 2));
  return localAccount();
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 6e6) reject(new Error('Body too large')); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { reject(new Error('Invalid JSON')); } });
  });
}

http.createServer(async (req, res) => {
  const deny = (code, msg) => { res.writeHead(code, { 'Content-Type': 'text/plain' }); res.end(msg); };
  try {
    if (!ALLOWED_HOSTS.has(req.headers.host)) return deny(403, 'Forbidden host');
    if (req.headers.origin && !ALLOWED_HOSTS.has(req.headers.origin.replace(/^https?:\/\//, ''))) return deny(403, 'Forbidden origin');
    const url = new URL(req.url, `http://${req.headers.host}`);

    if (url.pathname === '/api/admin') {
      const body = req.method === 'POST' ? await readBody(req) : {};
      const out = await handle({
        method: req.method, route: url.searchParams.get('route') || '', query: url.searchParams,
        headers: req.headers, body, secure: false,
      }, {
        mode: 'local',
        account: localAccount,
        changePassword,
        openStore: async () => { store.begin(); return store; },
      });
      res.writeHead(out.status, { 'Cache-Control': 'no-store', ...out.headers });
      return res.end(out.body);
    }

    if (url.pathname === '/' || url.pathname === '/admin') { res.writeHead(302, { Location: '/admin/' }); return res.end(); }
    if (req.method !== 'GET' || !url.pathname.startsWith('/admin/')) return deny(404, 'Not found');
    const file = url.pathname === '/admin/' ? 'index.html' : decodeURIComponent(url.pathname.slice('/admin/'.length));
    const full = path.resolve(UI_DIR, file);
    if (!full.startsWith(UI_DIR + path.sep) || !fs.existsSync(full)) return deny(404, 'Not found');
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(full)] || 'application/octet-stream', 'Cache-Control': 'no-store', 'X-Frame-Options': 'DENY' });
    res.end(fs.readFileSync(full));
  } catch (e) {
    deny(400, e.message);
  }
}).listen(PORT, '127.0.0.1', () => {
  console.log(`SEO admin (local) at http://localhost:${PORT}/admin/`);
  console.log(`Editing files in ${SITE_ROOT}`);
});
