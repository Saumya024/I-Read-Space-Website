// SEO engine for a static HTML site. Node built-ins only.
// The HTML files are the source of truth for meta tags; seo-admin/seo-config.json holds
// global code, schema settings, per-page extras and sitemap options.
// All file access goes through the active store (local folder or GitHub repo), see store.mjs.
import crypto from 'node:crypto';
import { normRel } from './store.mjs';

const CONFIG_FILE = 'seo-admin/seo-config.json';
// Folders that are never site pages.
const SKIP_DIRS = new Set(['node_modules', 'seo-admin', '.git', '.vercel', '.github', 'admin', 'api']);

let store = null;
/** Select the store used by every function in this module (one request at a time). */
export function useStore(s) { store = s; }
export function getStore() { return store; }

// ---------------------------------------------------------------- config

const DEFAULT_CONFIG = {
  siteUrl: 'https://ireadspace.com',
  siteName: 'I Read Space',
  globalCode: { head: '', bodyOpen: '', footer: '' },
  schema: {
    enabled: true,
    breadcrumbs: true,
    organization: {
      id: 'https://ireadspace.com/#organization',
      name: 'I Read Space',
      url: 'https://ireadspace.com',
      logo: 'https://ireadspace.com/assets/images/23.png',
    },
    websiteId: 'https://ireadspace.com/#website',
    author: { name: 'Saumyaa S Singh', url: 'https://ireadspace.com/about.html' },
    articleFolders: ['insights'],
    sections: {
      insights: { name: 'Insights', url: '/insights.html' },
      modalities: { name: 'Healing Practices', url: '/alternative-healing-practices.html' },
      services: { name: 'Services', url: '/services/' },
      practice: { name: 'Reset', url: '/reset-now.html' },
    },
    pageTypes: {
      'about.html': 'AboutPage',
      'insights.html': 'CollectionPage',
      'alternative-healing-practices.html': 'CollectionPage',
      'services/index.html': 'CollectionPage',
    },
  },
  sitemap: {
    exclude: ['404.html', '*-backup.html', 'test-*.html', 'google*.html'],
    respectRobots: true,
  },
  pages: {},
  lastmod: {},
};

function merge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over ?? base;
  const out = { ...base };
  for (const k of Object.keys(over || {})) {
    out[k] = (k in base && typeof base[k] === 'object' && !Array.isArray(base[k]) && base[k] !== null)
      ? merge(base[k], over[k]) : over[k];
  }
  return out;
}

export function loadConfig() {
  if (!store.cache.config) {
    let saved = {};
    try { saved = JSON.parse(store.read(CONFIG_FILE)); } catch {}
    store.cache.config = merge(DEFAULT_CONFIG, saved);
  }
  return structuredClone(store.cache.config);
}

export function saveConfig(cfg) {
  store.cache.config = structuredClone(cfg);
  writeData(CONFIG_FILE, JSON.stringify(cfg, null, 2) + '\n');
}

// ---------------------------------------------------------------- files

export function listPages() {
  return store.list()
    .filter((rel) => rel.toLowerCase().endsWith('.html'))
    .filter((rel) => !rel.split('/').some((seg, i, a) => (i < a.length - 1 && (seg.startsWith('.') || SKIP_DIRS.has(seg)))))
    .sort((a, b) => (a === 'index.html' ? -1 : b === 'index.html' ? 1 : a.localeCompare(b)));
}

/** Normalise a site path and refuse the admin/tool folders. */
export function safeRel(rel) {
  const n = normRel(rel);
  if (SKIP_DIRS.has(n.split('/')[0])) throw new Error('Path not allowed');
  return n;
}

export function readPage(rel) {
  const n = safeRel(rel);
  if (!n.toLowerCase().endsWith('.html')) throw new Error('Not an HTML page');
  return store.read(n);
}

export function readText(rel) { return store.read(normRel(rel)); }
export function fileExists(rel) { return store.has(normRel(rel)); }

/** Write a file in the tool's own data folder (seo-admin/). */
export function writeData(rel, content) {
  const n = normRel(rel);
  if (!n.startsWith('seo-admin/')) throw new Error('Data files live in seo-admin/');
  store.write(n, content);
}

/** Write a site file (a backup of the old version is kept by the store). */
export function writeSiteFile(rel, content) {
  const n = safeRel(rel);
  if (store.has(n)) {
    const old = Buffer.isBuffer(content) ? store.readBuf(n) : store.read(n);
    if (Buffer.isBuffer(content) ? old.equals(content) : old === content) return false;
  }
  store.write(n, content);
  return true;
}

export function deleteSiteFile(rel) { return store.remove(safeRel(rel)); }

// ---------------------------------------------------------------- html helpers

const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export function decode(s = '') {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') return String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    return ENT[e.toLowerCase()] ?? m;
  });
}
export function escAttr(s = '') {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
const escText = (s = '') => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function parseAttrs(tag) {
  const attrs = {};
  const body = tag.replace(/^<\w+/, '').replace(/\/?>$/, '');
  const re = /([^\s=\/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m;
  while ((m = re.exec(body))) attrs[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? '');
  return attrs;
}

function splitHead(html) {
  const i = html.search(/<\/head>/i);
  if (i < 0) return null;
  return [html.slice(0, i), html.slice(i)];
}

// Managed blocks written by this tool. Everything between the markers is regenerated.
const BLOCKS = {
  schema: ['<!-- seo-admin:schema -->', '<!-- /seo-admin:schema -->'],
  head: ['<!-- seo-admin:head-code -->', '<!-- /seo-admin:head-code -->'],
  body: ['<!-- seo-admin:body-open -->', '<!-- /seo-admin:body-open -->'],
  footer: ['<!-- seo-admin:footer-code -->', '<!-- /seo-admin:footer-code -->'],
};
const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function stripBlocks(html) {
  for (const [a, b] of Object.values(BLOCKS)) {
    // Blocks are inserted as "<marker>\n...\n<end-marker>\n", so this restores the page exactly.
    html = html.replace(new RegExp(`${reEsc(a)}[\\s\\S]*?${reEsc(b)}\\n`, 'g'), '');
  }
  return html;
}

// Meta fields the editor manages: key -> how it lives in the <head>.
export const META_FIELDS = [
  { key: 'title', kind: 'title' },
  { key: 'description', kind: 'meta', attr: 'name' },
  { key: 'keywords', kind: 'meta', attr: 'name' },
  { key: 'robots', kind: 'meta', attr: 'name' },
  { key: 'canonical', kind: 'link', rel: 'canonical' },
  { key: 'og:title', kind: 'meta', attr: 'property' },
  { key: 'og:description', kind: 'meta', attr: 'property' },
  { key: 'og:image', kind: 'meta', attr: 'property' },
  { key: 'og:type', kind: 'meta', attr: 'property' },
  { key: 'og:url', kind: 'meta', attr: 'property' },
  { key: 'twitter:card', kind: 'meta', attr: 'name' },
  { key: 'twitter:title', kind: 'meta', attr: 'name' },
  { key: 'twitter:description', kind: 'meta', attr: 'name' },
  { key: 'twitter:image', kind: 'meta', attr: 'name' },
];

function findMeta(head, key) {
  const re = /<meta\b[^>]*>/gi;
  let m;
  while ((m = re.exec(head))) {
    const a = parseAttrs(m[0]);
    if ((a.name || a.property || '').toLowerCase() === key) return { start: m.index, end: m.index + m[0].length, value: a.content ?? '' };
  }
  return null;
}
function findLink(head, rel) {
  const re = /<link\b[^>]*>/gi;
  let m;
  while ((m = re.exec(head))) {
    const a = parseAttrs(m[0]);
    if ((a.rel || '').toLowerCase() === rel) return { start: m.index, end: m.index + m[0].length, value: a.href ?? '' };
  }
  return null;
}
function findTitle(head) {
  const m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head);
  return m ? { start: m.index, end: m.index + m[0].length, value: decode(m[1].trim()) } : null;
}

export function readMeta(html) {
  const parts = splitHead(html);
  const head = parts ? parts[0] : '';
  const out = {};
  for (const f of META_FIELDS) {
    const hit = f.kind === 'title' ? findTitle(head) : f.kind === 'link' ? findLink(head, f.rel) : findMeta(head, f.key);
    out[f.key] = hit ? hit.value : '';
  }
  return out;
}

function removeTagLine(head, start, end) {
  let s = start, e = end;
  while (s > 0 && (head[s - 1] === ' ' || head[s - 1] === '\t')) s--;
  if (head[e] === '\r') e++;
  if (head[e] === '\n' && (s === 0 || head[s - 1] === '\n')) e++;
  return head.slice(0, s) + head.slice(e);
}

/** Set meta values in the <head>. Empty string removes the tag; undefined leaves it alone. */
export function writeMeta(html, values) {
  const parts = splitHead(html);
  if (!parts) throw new Error('Page has no </head>');
  let [head, rest] = parts;
  const indent = (/\n([ \t]*)<title/i.exec(head) || /\n([ \t]*)<meta/i.exec(head) || [, '  '])[1];
  for (const f of META_FIELDS) {
    if (!(f.key in values) || values[f.key] === undefined) continue;
    const v = String(values[f.key]).trim();
    if (f.kind === 'title') {
      const hit = findTitle(head);
      const tag = `<title>${escText(v)}</title>`;
      if (hit) head = head.slice(0, hit.start) + tag + head.slice(hit.end);
      else if (v) head = insertAfterAnchor(head, tag, indent);
      continue;
    }
    const hit = f.kind === 'link' ? findLink(head, f.rel) : findMeta(head, f.key);
    if (hit && hit.value === v) continue;
    const tag = f.kind === 'link'
      ? `<link rel="${f.rel}" href="${escAttr(v)}" />`
      : `<meta ${f.attr}="${f.key}" content="${escAttr(v)}" />`;
    if (!v) { if (hit) head = removeTagLine(head, hit.start, hit.end); }
    else if (hit) head = head.slice(0, hit.start) + tag + head.slice(hit.end);
    else head = insertAfterAnchor(head, tag, indent);
  }
  return head + rest;
}

function insertAfterAnchor(head, tag, indent) {
  // After the <title> (or charset/viewport meta), keeping SEO tags grouped near the top.
  const anchors = [/<title\b[\s\S]*?<\/title>/i, /<meta\b[^>]*name=["']viewport["'][^>]*>/i, /<meta\b[^>]*charset[^>]*>/i];
  for (const re of anchors) {
    const m = re.exec(head);
    if (m) {
      // Find the last SEO tag already following the anchor to append after it.
      const pos = m.index + m[0].length;
      return head.slice(0, pos) + '\n' + indent + tag + head.slice(pos);
    }
  }
  return head + indent + tag + '\n';
}

// ---------------------------------------------------------------- page info / audit

function textOf(html) {
  return decode(html.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
}

export function pageInfo(rel, html) {
  const meta = readMeta(html);
  const noBlocks = stripBlocks(html);
  const bodyM = /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(noBlocks);
  const body = bodyM ? bodyM[1] : '';
  const cleanBody = body.replace(/<script\b[\s\S]*?<\/script>/gi, '').replace(/<style\b[\s\S]*?<\/style>/gi, '');
  const h1s = [...cleanBody.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((m) => textOf(m[1]));
  const imgs = [...cleanBody.matchAll(/<img\b[^>]*>/gi)].map((m) => parseAttrs(m[0]));
  const schemaTypes = [];
  let schemaErrors = 0;
  for (const m of noBlocks.matchAll(/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try { collectTypes(JSON.parse(m[1]), schemaTypes); } catch { schemaErrors++; }
  }
  return {
    path: rel,
    meta,
    h1: h1s,
    words: textOf(cleanBody).split(' ').filter(Boolean).length,
    imgsNoAlt: imgs.filter((a) => !('alt' in a)).length,
    imgs: imgs.length,
    schemaTypes: [...new Set(schemaTypes)],
    schemaErrors,
    noindex: /noindex/i.test(meta.robots),
    hasHead: /<\/head>/i.test(html),
  };
}

function collectTypes(node, out) {
  if (Array.isArray(node)) return node.forEach((n) => collectTypes(n, out));
  if (node && typeof node === 'object') {
    if (node['@type']) [].concat(node['@type']).forEach((t) => out.push(t));
    if (node['@graph']) collectTypes(node['@graph'], out);
  }
}

export function auditPage(info, expectedUrl) {
  const issues = [];
  const add = (level, msg) => issues.push({ level, msg });
  if (!info.hasHead) return { issues: [{ level: 'info', msg: 'Not a full HTML page (e.g. verification file), skipped' }], score: 100 };
  const { meta } = info;
  const tl = meta.title.length, dl = meta.description.length;
  if (!tl) add('error', 'Missing <title>');
  else if (tl > 65) add('warn', `Title is ${tl} chars (aim for 30–60)`);
  else if (tl < 25) add('warn', `Title is short (${tl} chars)`);
  if (!dl) add('error', 'Missing meta description');
  else if (dl > 165) add('warn', `Description is ${dl} chars (aim for 70–160)`);
  else if (dl < 70) add('warn', `Description is short (${dl} chars)`);
  if (!info.noindex) {
    if (!meta.canonical) add('error', 'Missing canonical URL');
    else if (expectedUrl && meta.canonical !== expectedUrl) add('info', `Canonical points to ${meta.canonical}`);
    if (!meta['og:title']) add('warn', 'Missing og:title (social sharing)');
    if (!meta['og:image']) add('warn', 'Missing og:image (social sharing)');
    if (info.h1.length === 0) add('error', 'No <h1> heading');
    if (info.h1.length > 1) add('warn', `${info.h1.length} <h1> headings (use one)`);
    if (info.imgsNoAlt) add('warn', `${info.imgsNoAlt} image(s) without alt text`);
    if (info.words < 250) add('info', `Thin content (${info.words} words)`);
  }
  if (info.schemaErrors) add('error', `${info.schemaErrors} invalid JSON-LD block(s)`);
  const penalty = issues.reduce((s, i) => s + (i.level === 'error' ? 20 : i.level === 'warn' ? 8 : 2), 0);
  return { issues, score: Math.max(0, 100 - penalty) };
}

// ---------------------------------------------------------------- urls

export function pageUrl(cfg, rel) {
  const base = cfg.siteUrl.replace(/\/$/, '');
  if (rel === 'index.html') return base + '/';
  if (rel.endsWith('/index.html')) return `${base}/${rel.slice(0, -'index.html'.length)}`;
  return `${base}/${rel}`;
}

function absUrl(cfg, u) {
  if (!u) return u;
  if (/^https?:\/\//i.test(u)) return u;
  return cfg.siteUrl.replace(/\/$/, '') + '/' + u.replace(/^\//, '');
}

function shortName(meta, info, cfg) {
  if (info.h1[0]) return info.h1[0];
  const t = meta.title.split(/\s+[|–—-]\s+/)[0].trim();
  return t || cfg.siteName;
}

// ---------------------------------------------------------------- lastmod tracking

function contentHash(html) {
  return crypto.createHash('sha1').update(stripBlocks(html).replace(/\s+/g, ' ')).digest('hex').slice(0, 16);
}

function existingSitemapDate(cfg, url) {
  if (!store.cache.sitemapDates) {
    const dates = {};
    try {
      const xml = store.read('sitemap.xml');
      for (const m of xml.matchAll(/<loc>([^<]+)<\/loc>\s*<lastmod>([^<]+)<\/lastmod>/g)) dates[m[1].trim()] = m[2].trim().slice(0, 10);
    } catch {}
    store.cache.sitemapDates = dates;
  }
  return store.cache.sitemapDates[url];
}

const today = () => new Date().toISOString().slice(0, 10);

/** Returns {modified, firstSeen}; updates cfg.lastmod when the page content changed. */
export function trackLastmod(cfg, rel, html) {
  const hash = contentHash(html);
  const rec = cfg.lastmod[rel];
  if (rec && rec.hash === hash) return rec;
  if (!rec) {
    let date = existingSitemapDate(cfg, pageUrl(cfg, rel));
    if (!date) {
      const m = store.has(rel) && store.mtime(rel);
      date = m ? m.toISOString().slice(0, 10) : today(); // new page, or no file dates (GitHub)
    }
    cfg.lastmod[rel] = { hash, date, firstSeen: date };
  } else {
    cfg.lastmod[rel] = { hash, date: today(), firstSeen: rec.firstSeen || rec.date };
  }
  return cfg.lastmod[rel];
}

// ---------------------------------------------------------------- schema

export function buildAutoSchema(cfg, rel, html) {
  const sc = cfg.schema;
  const pc = cfg.pages[rel] || {};
  const info = pageInfo(rel, html);
  if (!sc.enabled || pc.schemaType === 'none' || info.noindex) return [];
  const meta = info.meta;
  const url = meta.canonical || pageUrl(cfg, rel);
  const name = shortName(meta, info, cfg);
  const lm = trackLastmod(cfg, rel, html);
  const image = absUrl(cfg, meta['og:image']);
  const graph = [];

  const org = sc.organization;
  if (!info.schemaTypes.includes('Organization')) {
    graph.push({ '@type': 'Organization', '@id': org.id, name: org.name, url: org.url, logo: org.logo });
  }
  if (!info.schemaTypes.includes('WebSite')) {
    graph.push({ '@type': 'WebSite', '@id': sc.websiteId, url: cfg.siteUrl.replace(/\/$/, '') + '/', name: cfg.siteName, publisher: { '@id': org.id } });
  }

  const folder = rel.includes('/') ? rel.split('/')[0] : '';
  let type = pc.schemaType || sc.pageTypes[rel] || '';
  if (!type) type = sc.articleFolders.includes(folder) && !rel.endsWith('index.html') ? 'Article' : 'WebPage';

  const webPage = {
    '@type': type === 'Article' || type === 'BlogPosting' ? 'WebPage' : type,
    '@id': url + '#webpage',
    url,
    name,
    description: meta.description || undefined,
    isPartOf: { '@id': sc.websiteId },
    about: { '@id': org.id },
    inLanguage: (/<html\b[^>]*lang=["']([^"']+)/i.exec(html) || [, 'en'])[1],
    primaryImageOfPage: image ? { '@type': 'ImageObject', url: image } : undefined,
    dateModified: lm.date,
  };
  if (sc.breadcrumbs && rel !== 'index.html') webPage.breadcrumb = { '@id': url + '#breadcrumb' };
  graph.push(webPage);

  if (type === 'Article' || type === 'BlogPosting') {
    graph.push({
      '@type': type,
      '@id': url + '#article',
      headline: name.slice(0, 110),
      description: meta.description || undefined,
      image: image || undefined,
      author: { '@type': 'Person', name: sc.author.name, url: sc.author.url },
      publisher: { '@id': org.id },
      datePublished: pc.datePublished || lm.firstSeen,
      dateModified: lm.date,
      mainEntityOfPage: { '@id': url + '#webpage' },
    });
  }

  if (sc.breadcrumbs && rel !== 'index.html') {
    const items = [{ name: 'Home', item: cfg.siteUrl.replace(/\/$/, '') + '/' }];
    const sec = folder && sc.sections[folder];
    if (sec && absUrl(cfg, sec.url) !== url) items.push({ name: sec.name, item: absUrl(cfg, sec.url) });
    items.push({ name, item: url });
    graph.push({
      '@type': 'BreadcrumbList',
      '@id': url + '#breadcrumb',
      itemListElement: items.map((it, i) => ({ '@type': 'ListItem', position: i + 1, name: it.name, item: it.item })),
    });
  }

  return [{ '@context': 'https://schema.org', '@graph': graph }];
}

function jsonLdScript(obj) {
  const json = JSON.stringify(obj, null, 2).replace(/</g, '\\u003c');
  return `<script type="application/ld+json">\n${json}\n</script>`;
}

// ---------------------------------------------------------------- apply managed blocks

/** Rebuild all managed blocks (schema + code boxes) for one page. */
export function applyBlocks(cfg, rel, html) {
  if (!/<\/head>/i.test(html)) return html;
  const pc = cfg.pages[rel] || {};
  const g = cfg.globalCode;
  let out = stripBlocks(html);

  const schemaParts = buildAutoSchema(cfg, rel, out).map(jsonLdScript);
  if (pc.customSchema && pc.customSchema.trim()) {
    const parsed = JSON.parse(pc.customSchema);
    [].concat(parsed).forEach((o) => schemaParts.push(jsonLdScript(o)));
  }
  const wrap = (key, content) => `${BLOCKS[key][0]}\n${content}\n${BLOCKS[key][1]}\n`;
  const join = (...xs) => xs.map((x) => (x || '').trim()).filter(Boolean).join('\n');

  let headAdd = '';
  if (schemaParts.length) headAdd += wrap('schema', schemaParts.join('\n'));
  const headCode = join(g.head, pc.headCode);
  if (headCode) headAdd += wrap('head', headCode);
  if (headAdd) out = out.replace(/<\/head>/i, (m) => headAdd + m);

  const bodyCode = join(g.bodyOpen, pc.bodyCode);
  if (bodyCode) out = out.replace(/<body\b[^>]*>/i, (m) => m + wrap('body', bodyCode));

  const footCode = join(pc.footerCode, g.footer);
  if (footCode) {
    const i = out.search(/<\/body>(?![\s\S]*<\/body>)/i);
    if (i >= 0) out = out.slice(0, i) + wrap('footer', footCode) + out.slice(i);
  }
  return out;
}

export function applyAll(cfg) {
  let changed = 0;
  const errors = [];
  for (const rel of listPages()) {
    try {
      const html = readPage(rel);
      const next = applyBlocks(cfg, rel, html);
      if (writeSiteFile(rel, next)) changed++;
    } catch (e) { errors.push(`${rel}: ${e.message}`); }
  }
  saveConfig(cfg);
  return { changed, errors };
}

// ---------------------------------------------------------------- sitemap / robots

function globToRe(g) {
  return new RegExp('^' + g.split('*').map(reEsc).join('.*') + '$', 'i');
}

export function robotsDisallows() {
  try {
    const txt = store.read('robots.txt');
    return [...txt.matchAll(/^\s*Disallow:\s*(\S+)/gim)].map((m) => m[1]);
  } catch { return []; }
}

export function sitemapEntries(cfg) {
  const ex = cfg.sitemap.exclude.map(globToRe);
  const dis = cfg.sitemap.respectRobots ? robotsDisallows() : [];
  const seen = new Set();
  const entries = [];
  const skipped = [];
  const all = listPages();
  const allUrls = new Set(all.map((r) => pageUrl(cfg, r)));
  for (const rel of all) {
    const pc = cfg.pages[rel] || {};
    const html = readPage(rel);
    const info = pageInfo(rel, html);
    const base = rel.split('/').pop();
    let why = '';
    if (!info.hasHead) why = 'not a full page';
    else if (pc.sitemapExclude) why = 'excluded in page settings';
    else if (info.noindex) why = 'noindex';
    else if (ex.some((r) => r.test(rel) || r.test(base))) why = 'matches exclude pattern';
    else if (dis.some((d) => ('/' + rel).startsWith(d))) why = 'disallowed in robots.txt';
    let loc = pageUrl(cfg, rel);
    const canon = info.meta.canonical;
    if (!why && canon && canon.startsWith(cfg.siteUrl) && canon !== loc) {
      if (allUrls.has(canon)) why = `canonical points to ${canon}`;
      else loc = canon;
    }
    if (!why && seen.has(loc)) why = 'duplicate URL';
    if (why) { skipped.push({ path: rel, why }); continue; }
    seen.add(loc);
    const lm = trackLastmod(cfg, rel, html);
    const depth = rel.split('/').length - 1;
    let priority = pc.priority || (rel === 'index.html' ? '1.0' : depth === 0 ? '0.8' : rel.startsWith('services/') ? '0.8' : '0.6');
    let changefreq = pc.changefreq || (rel === 'index.html' || rel.startsWith('insights') ? 'weekly' : 'monthly');
    entries.push({ path: rel, loc, lastmod: lm.date, changefreq, priority });
  }
  return { entries, skipped };
}

export function sitemapXml(entries) {
  const body = entries.map((e) => `  <url>\n    <loc>${escText(e.loc)}</loc>\n    <lastmod>${e.lastmod}</lastmod>\n    <changefreq>${e.changefreq}</changefreq>\n    <priority>${e.priority}</priority>\n  </url>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${body}\n</urlset>\n`;
}

export function currentSitemapUrls() {
  try {
    const xml = store.read('sitemap.xml');
    return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
  } catch { return []; }
}

export function writeSitemap(cfg) {
  const { entries } = sitemapEntries(cfg);
  writeSiteFile('sitemap.xml', sitemapXml(entries));
  saveConfig(cfg);
  return entries.length;
}
