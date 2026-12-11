// Set or reset the LOCAL admin login (for the panel on this computer).
// Usage (from the site folder):  node seo-admin/set-login.mjs admin <new-password>
// For the live panel on Vercel, use:  node seo-admin/make-vercel-env.mjs admin <password>
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hashPassword, validateNew } from '../api/_seo/auth.mjs';

const [username, password] = process.argv.slice(2);
if (!username || !password) {
  console.log('Usage: node seo-admin/set-login.mjs <username> <password>');
  process.exit(1);
}
try {
  validateNew(username, password);
  const h = hashPassword(password);
  const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'auth.json');
  fs.writeFileSync(file, JSON.stringify({ username, salt: h.salt, hash: h.hash, secret: crypto.randomBytes(32).toString('hex'), created: new Date().toISOString() }, null, 2));
  console.log(`Local login saved for "${username}".`);
} catch (e) {
  console.error(e.message);
  process.exit(1);
}
