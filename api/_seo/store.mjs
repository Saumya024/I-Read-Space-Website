// File storage for the SEO admin.
//  - FsStore:     the site folder on this computer (local panel). Writes happen at once; old copies go to seo-admin/backups/.
//  - GitHubStore: the site's GitHub repo (live panel on Vercel). Reads the repo, collects changes,
//                 then commits them all as ONE commit; Vercel redeploys from that commit.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const IGNORE_DIRS = new Set(['node_modules', '.git', '.vercel']);
const TEXT_EXT = /\.(html?|css|js|mjs|cjs|json|xml|txt|md|svg|webmanifest|sql|gs|py|bat)$/i;

export function normRel(rel) {
  if (typeof rel !== 'string' || !rel.trim()) throw new Error('Missing path');
  const n = path.posix.normalize(rel.replace(/\\/g, '/')).replace(/^\/+/, '');
  if (!n || n === '.' || n.startsWith('../') || n === '..' || n.includes('\0')) throw new Error('Path outside site');
  return n;
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// ---------------------------------------------------------------- local folder

export class FsStore {
  constructor(root) {
    this.root = path.resolve(root);
    this.kind = 'local';
    this.backupStamp = null;
    this.cache = {};
  }
  begin() { this.backupStamp = stamp(); this.cache = {}; }
  full(rel) { return path.join(this.root, normRel(rel)); }
  list() {
    const out = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (IGNORE_DIRS.has(e.name)) continue;
        const f = path.join(dir, e.name);
        if (e.isDirectory()) { if (path.relative(this.root, f).split(path.sep).join('/') !== 'seo-admin/backups') walk(f); }
        else out.push(path.relative(this.root, f).split(path.sep).join('/'));
      }
    };
    walk(this.root);
    return out;
  }
  has(rel) { try { return fs.statSync(this.full(rel)).isFile(); } catch { return false; } }
  read(rel) { return fs.readFileSync(this.full(rel), 'utf8'); }
  readBuf(rel) { return fs.readFileSync(this.full(rel)); }
  mtime(rel) { try { return fs.statSync(this.full(rel)).mtime; } catch { return null; } }
  backup(rel) {
    if (!this.has(rel) || rel.startsWith('seo-admin/')) return;
    const b = path.join(this.root, 'seo-admin', 'backups', this.backupStamp || (this.backupStamp = stamp()), normRel(rel));
    if (fs.existsSync(b)) return;
    fs.mkdirSync(path.dirname(b), { recursive: true });
    fs.copyFileSync(this.full(rel), b);
  }
  write(rel, content) {
    this.backup(rel);
    const f = this.full(rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, content);
  }
  remove(rel) {
    if (!this.has(rel)) return false;
    this.backup(rel);
    fs.unlinkSync(this.full(rel));
    return true;
  }
  async commit() { return null; } // already on disk
}

// ---------------------------------------------------------------- GitHub repo

function untar(buf) {
  const files = new Map();
  const str = (b, s, l) => { const x = b.subarray(s, s + l); const z = x.indexOf(0); return x.subarray(0, z < 0 ? l : z).toString('utf8'); };
  let i = 0, paxPath = null, longName = null;
  while (i + 512 <= buf.length) {
    const h = buf.subarray(i, i + 512);
    if (h.every((b) => b === 0)) break;
    const name = str(h, 0, 100);
    const size = parseInt(str(h, 124, 12).trim() || '0', 8);
    const type = String.fromCharCode(h[156] || 48);
    const prefix = str(h, 345, 155);
    const data = buf.subarray(i + 512, i + 512 + size);
    i += 512 + Math.ceil(size / 512) * 512;
    if (type === 'x') { const m = /\d+ path=([^\n]*)\n/.exec(data.toString('utf8')); paxPath = m ? m[1] : null; continue; }
    if (type === 'g') continue;
    if (type === 'L') { longName = data.toString('utf8').replace(/\0[\s\S]*$/, ''); continue; }
    const full = paxPath || longName || (prefix ? `${prefix}/${name}` : name);
    paxPath = longName = null;
    if (type !== '0' && type !== '7') continue;
    const rel = full.split('/').slice(1).join('/'); // drop "owner-repo-sha/"
    if (rel) files.set(rel, Buffer.from(data));
  }
  return files;
}

const repoCache = { sha: null, files: null };

export class GitHubStore {
  constructor({ token, repo, branch = 'main' }) {
    if (!token || !repo) throw new Error('GITHUB_TOKEN and GITHUB_REPO must be set in Vercel → Settings → Environment Variables');
    this.token = token; this.repo = repo; this.branch = branch;
    this.kind = 'github';
    this.overlay = new Map(); // rel -> Buffer (written) | null (deleted)
    this.cache = {};
  }
  async gh(p, opts = {}) {
    const res = await fetch(`https://api.github.com/repos/${this.repo}${p}`, {
      ...opts,
      headers: {
        Authorization: `Bearer ${this.token}`, Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'seo-admin',
        ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      if (res.status === 401) throw new Error('GitHub token is invalid or expired (GITHUB_TOKEN)');
      if (res.status === 404) throw new Error(`GitHub repo "${this.repo}" or branch "${this.branch}" not found, or the token cannot access it`);
      if (res.status === 409 || res.status === 422) { const e = new Error('The site changed on GitHub while saving. Please try again.'); e.github = t; throw e; }
      throw new Error(`GitHub error ${res.status}: ${t.slice(0, 200)}`);
    }
    return res;
  }
  /** Load the latest commit of the branch (cached while unchanged). */
  async begin() {
    const ref = await (await this.gh(`/git/ref/heads/${encodeURIComponent(this.branch)}`)).json();
    this.sha = ref.object.sha;
    if (repoCache.sha !== this.sha) {
      const tar = await this.gh(`/tarball/${this.sha}`);
      const buf = zlib.gunzipSync(Buffer.from(await tar.arrayBuffer()));
      repoCache.files = untar(buf);
      repoCache.sha = this.sha;
    }
    this.base = repoCache.files;
    this.overlay = new Map();
    this.cache = {};
  }
  list() {
    const s = new Set(this.base.keys());
    for (const [k, v] of this.overlay) v === null ? s.delete(k) : s.add(k);
    return [...s];
  }
  get(rel) { rel = normRel(rel); return this.overlay.has(rel) ? this.overlay.get(rel) : (this.base.get(rel) ?? null); }
  has(rel) { return this.get(rel) !== null; }
  readBuf(rel) { const b = this.get(rel); if (b === null) { const e = new Error(`File not found: ${rel}`); e.code = 'ENOENT'; throw e; } return b; }
  read(rel) { return this.readBuf(rel).toString('utf8'); }
  mtime() { return null; }
  write(rel, content) { this.overlay.set(normRel(rel), Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8')); }
  remove(rel) { if (!this.has(rel)) return false; this.overlay.set(normRel(rel), null); return true; }

  /** Commit every change made during this request as one commit. Returns the commit sha (or null). */
  async commit(message) {
    const changes = [...this.overlay].filter(([rel, buf]) => {
      const old = this.base.get(rel);
      return buf === null ? old !== undefined : !(old && old.equals(buf));
    });
    if (!changes.length) return null;
    const parent = await (await this.gh(`/git/commits/${this.sha}`)).json();
    const tree = [];
    for (const [rel, buf] of changes) {
      if (buf === null) { tree.push({ path: rel, mode: '100644', type: 'blob', sha: null }); continue; }
      if (TEXT_EXT.test(rel)) { tree.push({ path: rel, mode: '100644', type: 'blob', content: buf.toString('utf8') }); continue; }
      const blob = await (await this.gh('/git/blobs', { method: 'POST', body: JSON.stringify({ content: buf.toString('base64'), encoding: 'base64' }) })).json();
      tree.push({ path: rel, mode: '100644', type: 'blob', sha: blob.sha });
    }
    const newTree = await (await this.gh('/git/trees', { method: 'POST', body: JSON.stringify({ base_tree: parent.tree.sha, tree }) })).json();
    const commit = await (await this.gh('/git/commits', { method: 'POST', body: JSON.stringify({ message, tree: newTree.sha, parents: [this.sha] }) })).json();
    await this.gh(`/git/refs/heads/${encodeURIComponent(this.branch)}`, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha, force: false }) });
    // Keep the in-memory copy in step so the next request does not download the repo again.
    const files = new Map(this.base);
    for (const [rel, buf] of changes) buf === null ? files.delete(rel) : files.set(rel, buf);
    repoCache.files = files; repoCache.sha = commit.sha;
    this.base = files; this.sha = commit.sha; this.overlay = new Map();
    return commit.sha;
  }
}
