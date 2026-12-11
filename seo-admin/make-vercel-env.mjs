// Creates the login values for the LIVE panel and writes them to seo-admin/vercel-env.txt
// (git-ignored). Copy each line into Vercel → Project → Settings → Environment Variables.
// Usage:  node seo-admin/make-vercel-env.mjs admin <password> [owner/repo] [branch]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { hashPassword, validateNew } from '../api/_seo/auth.mjs';

const [username, password, repo = 'OWNER/REPO', branch = 'main'] = process.argv.slice(2);
if (!username || !password) {
  console.log('Usage: node seo-admin/make-vercel-env.mjs <username> <password> [owner/repo] [branch]');
  process.exit(1);
}
validateNew(username, password);
const out = path.join(path.dirname(fileURLToPath(import.meta.url)), 'vercel-env.txt');
fs.writeFileSync(out, [
  '# Add each of these in Vercel → your project → Settings → Environment Variables (Production).',
  '# Keep this file private. It is git-ignored and never deployed.',
  '',
  `ADMIN_USER=${username}`,
  `ADMIN_PASS_HASH=${hashPassword(password).packed}`,
  `SESSION_SECRET=${crypto.randomBytes(32).toString('hex')}`,
  `GITHUB_REPO=${repo}`,
  `GITHUB_BRANCH=${branch}`,
  'GITHUB_TOKEN=<paste your GitHub fine-grained token here>',
  '',
].join('\n'));
console.log(`Written: ${out}`);
