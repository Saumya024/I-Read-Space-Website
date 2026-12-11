// All admin API routes, shared by the local server (seo-admin/server.mjs) and the
// live Vercel function (api/admin.mjs).
//
// handle(req, env) -> { status, headers, body }
//   req: { method, route, query: URLSearchParams, headers, body, secure }
//   env: { openStore(): Promise<store>, account(): acct|null, changePassword?(user, newUser, newPass), mode }
import * as seo from './lib.mjs';
import * as auth from './auth.mjs';

const json = (status, body, headers = {}) => ({ status, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });

// One request at a time: the engine keeps the active store in module state.
let queue = Promise.resolve();
function exclusive(fn) {
  const run = queue.then(fn, fn);
  queue = run.catch(() => {});
  return run;
}

function pageSummary(cfg, rel) {
  const html = seo.readPage(rel);
  const info = seo.pageInfo(rel, html);
  const audit = seo.auditPage(info, seo.pageUrl(cfg, rel));
  return { path: rel, title: info.meta.title, description: info.meta.description, noindex: info.noindex, hasHead: info.hasHead, schemaTypes: info.schemaTypes, ...audit };
}

// [handler, commit message or null for read-only]
const routes = {
  'GET pages': [() => {
    const cfg = seo.loadConfig();
    const pages = seo.listPages().map((p) => pageSummary(cfg, p));
    const dup = (field, label) => {
      const by = {};
      pages.filter((p) => !p.noindex && p[field]).forEach((p) => (by[p[field]] ||= []).push(p));
      Object.values(by).filter((g) => g.length > 1).forEach((g) => g.forEach((p) => {
        p.issues.push({ level: 'warn', msg: `Duplicate ${label} (shared with ${g.length - 1} other page${g.length > 2 ? 's' : ''})` });
        p.score = Math.max(0, p.score - 8);
      }));
    };
    dup('title', 'title'); dup('description', 'description');
    return { pages, siteUrl: cfg.siteUrl };
  }],

  'GET page': [(q) => {
    const cfg = seo.loadConfig();
    const rel = seo.safeRel(q.get('path'));
    const html = seo.readPage(rel);
    const info = seo.pageInfo(rel, html);
    return {
      path: rel, url: seo.pageUrl(cfg, rel), meta: info.meta, info,
      audit: seo.auditPage(info, seo.pageUrl(cfg, rel)),
      config: cfg.pages[rel] || {},
      autoSchema: seo.buildAutoSchema(cfg, rel, html),
    };
  }],

  'POST page': [(q, body) => {
    const cfg = seo.loadConfig();
    const rel = seo.safeRel(body.path);
    let html = seo.readPage(rel);
    const pc = { ...(cfg.pages[rel] || {}), ...(body.config || {}) };
    if (pc.customSchema && pc.customSchema.trim()) {
      try { JSON.parse(pc.customSchema); } catch (e) { throw new Error('Custom schema is not valid JSON: ' + e.message); }
    }
    for (const k of Object.keys(pc)) if (pc[k] === '' || pc[k] === false || pc[k] == null) delete pc[k];
    if (Object.keys(pc).length) cfg.pages[rel] = pc; else delete cfg.pages[rel];
    if (body.meta) html = seo.writeMeta(html, body.meta);
    html = seo.applyBlocks(cfg, rel, html);
    const changed = seo.writeSiteFile(rel, html);
    seo.saveConfig(cfg);
    seo.writeSitemap(seo.loadConfig()); // noindex / sitemap options may have changed
    return { ok: true, changed };
  }, (b) => `SEO: update ${b.path}`],

  'GET settings': [() => {
    const cfg = seo.loadConfig();
    let robots = '';
    try { robots = seo.readText('robots.txt'); } catch {}
    const { pages, lastmod, ...settings } = cfg;
    return { settings, robots };
  }],

  'POST settings': [(q, body) => {
    const cfg = seo.loadConfig();
    for (const k of ['siteUrl', 'siteName', 'globalCode', 'schema', 'sitemap']) if (body[k] !== undefined) cfg[k] = body[k];
    seo.saveConfig(cfg);
    return { ok: true };
  }, () => 'SEO: update settings'],

  'POST apply-all': [() => {
    const r = seo.applyAll(seo.loadConfig());
    seo.writeSitemap(seo.loadConfig());
    return r;
  }, () => 'SEO: apply code and schema to all pages'],

  'GET sitemap': [() => {
    const cfg = seo.loadConfig();
    const { entries, skipped } = seo.sitemapEntries(cfg);
    const current = new Set(seo.currentSitemapUrls());
    const next = new Set(entries.map((e) => e.loc));
    return {
      xml: seo.sitemapXml(entries), count: entries.length, currentCount: current.size,
      added: [...next].filter((u) => !current.has(u)), removed: [...current].filter((u) => !next.has(u)), skipped,
    };
  }],

  'POST sitemap': [() => ({ ok: true, count: seo.writeSitemap(seo.loadConfig()) }), () => 'SEO: regenerate sitemap.xml'],

  'POST robots': [(q, body) => {
    if (typeof body.text !== 'string') throw new Error('Missing text');
    seo.writeSiteFile('robots.txt', body.text.replace(/\r\n/g, '\n'));
    return { ok: true };
  }, () => 'SEO: update robots.txt'],

};

const IMG_TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.avif': 'image/avif', '.svg': 'image/svg+xml' };

export async function handle(req, env) {
  const { method, route, query, headers, secure } = req;
  const key = `${method} ${route}`;
  try {
    if (method === 'POST' && !/application\/json/.test(headers['content-type'] || '')) return json(415, { error: 'JSON only' });
    const acct = env.account();

    if (key === 'GET auth') return json(200, { setUp: !!acct, user: auth.sessionUser(acct, headers.cookie), mode: env.mode, canChangePassword: !!(acct && acct.canChange) });
    if (key === 'POST login') {
      const b = req.body || {};
      auth.checkLogin(acct, b.username, b.password);
      return json(200, { ok: true }, { 'Set-Cookie': auth.sessionCookie(auth.createToken(acct), secure) });
    }
    if (key === 'POST logout') return json(200, { ok: true }, { 'Set-Cookie': auth.clearCookie(secure) });

    const user = auth.sessionUser(acct, headers.cookie);
    if (!user) return json(401, { error: 'Please log in' });

    if (key === 'POST password') {
      if (!acct.canChange || !env.changePassword) throw new Error('On the live site the password is set in Vercel (ADMIN_PASS_HASH). See seo-admin/README.md.');
      const b = req.body || {};
      auth.checkLogin(acct, user, b.current);
      auth.validateNew(b.username || user, b.password);
      const next = env.changePassword(b.username || user, b.password);
      return json(200, { ok: true }, { 'Set-Cookie': auth.sessionCookie(auth.createToken(next), secure) });
    }

    // Images from the site (so the editor can preview pictures that are not deployed yet).
    if (key === 'GET asset') {
      return await exclusive(async () => {
        const store = await env.openStore();
        const rel = seo.safeRel(query.get('path') || '');
        const ext = (rel.match(/\.[a-z0-9]+$/i) || [''])[0].toLowerCase();
        if (!rel.startsWith('assets/') || !IMG_TYPES[ext] || !store.has(rel)) return { status: 404, headers: { 'Content-Type': 'text/plain' }, body: 'Not found' };
        return { status: 200, headers: { 'Content-Type': IMG_TYPES[ext], 'Cache-Control': 'private, max-age=300' }, body: store.readBuf(rel) };
      });
    }

    const r = routes[key];
    if (!r) return json(404, { error: 'Unknown action' });
    const [fn, message] = r;
    return await exclusive(async () => {
      const store = await env.openStore();
      seo.useStore(store);
      const result = await fn(query, req.body || {});
      let commit = null;
      if (message) commit = await store.commit(message(req.body || {}) + ` (by ${user})`);
      return json(200, { ...result, commit, mode: env.mode });
    });
  } catch (e) {
    return json(400, { error: e.message });
  }
}
