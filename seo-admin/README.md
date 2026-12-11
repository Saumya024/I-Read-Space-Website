# SEO Admin for I Read Space

You can use the same admin panel in two places:

| | Address | Where changes are saved |
|---|---|---|
| **Live** | `https://ireadspace.com/admin/` | Committed to the GitHub repo. Vercel redeploys and the change is live in about 1–2 minutes. |
| Local | `http://localhost:4000/admin/` (run `seo-admin/start-seo-admin.bat`) | The files on this computer. |

Once the live panel is set up, use the live one. If you edit both locally and live, the two copies get out of step.

## What's in it

- **Pages & audit:** an SEO score and list of problems for every page.
- **Page editor:**
  - title, description, canonical, robots, Open Graph and Twitter tags
  - schema type and custom JSON-LD
  - code for that page only and sitemap options
- **Header / footer code:** code added to every page, such as Tag Manager and verification tags.
- **Schema settings:** automatic Organization, WebSite, WebPage, Breadcrumb and Article schema.
- **Sitemap & robots:** preview and write `sitemap.xml`, and edit `robots.txt`.

## Where things are stored (no database)

| What | File |
|---|---|
| SEO settings, code boxes, page options | `seo-admin/seo-config.json` |

On the live panel, every save is a GitHub commit, so GitHub keeps the full history. Any change can be seen or undone from the repo's commit list.

## Setting up the live panel (one time)

1. **Push this folder to the site's GitHub repo.** It includes `admin/` (the panel), `api/` (the server code) and `seo-admin/` (data and tools).
   - Never commit `seo-admin/auth.json`, `seo-admin/vercel-env.txt` or `seo-admin/backups/`. The `.gitignore` already excludes them.
2. **Create a GitHub token.** Go to GitHub → Settings → Developer settings → Fine-grained personal access tokens → Generate new token.
   - Repository access: *Only select repositories*, then pick the site repo.
   - Permissions: **Contents: Read and write**.
   - Expiration: up to 1 year. Put a reminder in your calendar to renew it.
3. **Add the environment variables in Vercel.** Go to the project → Settings → Environment Variables and add each line from `seo-admin/vercel-env.txt`, for Production:
   - `ADMIN_USER`, `ADMIN_PASS_HASH`, `SESSION_SECRET`
   - `GITHUB_REPO` (for example `yourname/I-Read-Space-Website`) and `GITHUB_BRANCH` (usually `main`)
   - `GITHUB_TOKEN` (the token from step 2)
4. **Redeploy.** Go to Deployments → the latest one → ⋯ → Redeploy. Then open `https://ireadspace.com/admin/`.

## Login

- **Live:** the username and password whose hash is in Vercel. To change the password, run the command below, replace `ADMIN_PASS_HASH` and `SESSION_SECRET` in Vercel, and redeploy:

  ```
  node seo-admin/make-vercel-env.mjs admin NewPassword
  ```

- **Local:** stored in `seo-admin/auth.json`. Use **Change password** in the panel, or run:

  ```
  node seo-admin/set-login.mjs admin NewPassword
  ```

- Sessions last 8 hours. After 5 wrong passwords, login is locked for 1 minute. `/admin/` and `/api/` are blocked in `robots.txt` and marked noindex.

## Limits on the live panel

- Each save takes a few seconds, and the public site shows it after Vercel's redeploy, about 1–2 minutes.

## Command line (local files)

- `node seo-admin/apply.mjs` re-applies code and schema to all pages and rewrites the sitemap.
