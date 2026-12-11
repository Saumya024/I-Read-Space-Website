// Live SEO admin API on Vercel:  /api/admin?route=<action>
// Saves changes as commits to the GitHub repo; Vercel then redeploys the site.
// Needs these Environment Variables in Vercel → Project → Settings:
//   GITHUB_TOKEN    fine-grained token with "Contents: Read and write" on the site repo
//   GITHUB_REPO     owner/repo-name
//   GITHUB_BRANCH   branch Vercel deploys from (usually main)
//   ADMIN_USER, ADMIN_PASS_HASH, SESSION_SECRET   (see seo-admin/vercel-env.txt)
import { handle } from './_seo/router.mjs';
import { GitHubStore } from './_seo/store.mjs';
import { envAccount } from './_seo/auth.mjs';

export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  const url = new URL(req.url, `https://${req.headers.host}`);
  // Refuse cross-site requests (the session cookie is SameSite=Strict as well).
  const origin = req.headers.origin;
  if (req.method !== 'GET' && origin && new URL(origin).host !== req.headers.host) {
    res.status(403).json({ error: 'Forbidden origin' });
    return;
  }
  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }

  const out = await handle({
    method: req.method,
    route: url.searchParams.get('route') || '',
    query: url.searchParams,
    headers: req.headers,
    body: body || {},
    secure: true,
  }, {
    mode: 'live',
    account: () => envAccount(),
    openStore: async () => {
      const s = new GitHubStore({ token: process.env.GITHUB_TOKEN, repo: process.env.GITHUB_REPO, branch: process.env.GITHUB_BRANCH || 'main' });
      await s.begin();
      return s;
    },
  });
  res.status(out.status);
  for (const [k, v] of Object.entries(out.headers)) res.setHeader(k, v);
  res.setHeader('Cache-Control', out.headers['Cache-Control'] || 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex');
  res.end(out.body);
}
