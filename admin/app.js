// SEO admin UI (vanilla JS).
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
// Where to open site pages: the local preview server, or the live site itself.
const PREVIEW_BASE = location.port === '4000' ? 'http://localhost:3000/' : '/';
// '/api/page?path=x' -> '/api/admin?route=page&path=x'
function apiUrl(p) {
  const m = /^\/api\/([^?]*)(?:\?(.*))?$/.exec(p);
  return '/api/admin?route=' + encodeURIComponent(m[1]) + (m[2] ? '&' + m[2] : '');
}
// Site images shown inside the panel come through the API (works before a deploy finishes).
const assetUrl = (src) => (/^\/assets\//.test(src || '') ? apiUrl('/api/asset?path=' + encodeURIComponent(src.slice(1))) : src);

async function api(path, body) {
  const res = await fetch(apiUrl(path), body === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (res.status === 401) { location.replace('login.html'); throw new Error('Session expired, please log in'); }
  const data = await res.json();
  if (!res.ok || data.error) throw new Error(data.error || res.statusText);
  if (data.commit) lastCommitAt = Date.now();
  return data;
}

let lastCommitAt = 0;
function toast(msg, isErr = false) {
  const t = $('#toast');
  if (!isErr && Date.now() - lastCommitAt < 4000) msg += ' Saved to GitHub: the live site updates in about 1–2 minutes.';
  t.textContent = msg; t.className = 'toast' + (isErr ? ' err' : ''); t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.hidden = true), isErr ? 7000 : 3500);
}

async function busy(btn, fn) {
  btn.disabled = true;
  try { await fn(); } catch (e) { toast(e.message, true); } finally { btn.disabled = false; }
}

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v);
  }
  kids.flat().forEach((k) => n.append(k instanceof Node ? k : document.createTextNode(k ?? '')));
  return n;
}

// ------------------------------------------------------------ tabs
function showTab(name) {
  $$('.side nav button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab').forEach((t) => t.classList.toggle('active', t.id === 'tab-' + name));
  if (name === 'sitemap') loadSitemap();
}
$$('.side nav button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

// ------------------------------------------------------------ dashboard
let pages = [];
async function loadPages() {
  const data = await api('/api/pages');
  pages = data.pages;
  const idx = pages.filter((p) => !p.noindex && p.hasHead);
  const avg = Math.round(idx.reduce((s, p) => s + p.score, 0) / (idx.length || 1));
  const errs = pages.filter((p) => p.issues.some((i) => i.level === 'error')).length;
  $('#stats').replaceChildren(
    el('span', { class: 'stat' }, el('b', {}, String(pages.length)), 'pages'),
    el('span', { class: 'stat' }, el('b', {}, String(avg)), 'avg score'),
    el('span', { class: 'stat' }, el('b', {}, String(errs)), 'with errors'),
  );
  const pick = $('#edPick');
  const cur = pick.value;
  pick.replaceChildren(el('option', { value: '' }, '— choose a page —'), ...pages.map((p) => el('option', { value: p.path }, p.path)));
  pick.value = cur;
  renderRows();
}

function scoreClass(s) { return s >= 85 ? 's-good' : s >= 60 ? 's-mid' : 's-bad'; }

function renderRows() {
  const q = $('#search').value.toLowerCase();
  const f = $('#filter').value;
  const rows = pages.filter((p) => {
    if (q && !(p.path + ' ' + p.title).toLowerCase().includes(q)) return false;
    if (f === 'error') return p.issues.some((i) => i.level === 'error');
    if (f === 'warn') return p.issues.some((i) => i.level === 'warn');
    if (f === 'noindex') return p.noindex;
    if (f === 'noschema') return !p.schemaTypes.length;
    return true;
  });
  $('#pageRows').replaceChildren(...rows.map((p) => {
    const counts = { error: 0, warn: 0, info: 0 };
    p.issues.forEach((i) => counts[i.level]++);
    return el('tr', { onclick: () => openPage(p.path), title: p.issues.map((i) => '• ' + i.msg).join('\n') },
      el('td', {}, el('span', { class: 'score ' + scoreClass(p.score) }, p.noindex ? '—' : String(p.score))),
      el('td', {}, el('div', { class: 'path' }, p.path), p.noindex ? el('span', { class: 'tag no' }, 'noindex') : ''),
      el('td', { class: 'ttl' }, p.title || el('i', { class: 'muted' }, 'no title')),
      el('td', {}, ...['error', 'warn', 'info'].filter((l) => counts[l]).map((l) => el('span', { class: 'pill ' + l }, `${counts[l]} ${l === 'warn' ? 'warning' : l}${counts[l] > 1 ? 's' : ''}`))),
      el('td', {}, ...p.schemaTypes.filter((t) => !['Question', 'Answer', 'ListItem', 'Country', 'City', 'Offer', 'EntryPoint', 'HowToStep', 'HowToSection', 'SearchAction', 'Person', 'ImageObject'].includes(t)).map((t) => el('span', { class: 'tag' }, t))),
    );
  }));
  if (!rows.length) $('#pageRows').replaceChildren(el('tr', {}, el('td', { colspan: 5, class: 'muted' }, 'No pages match.')));
}
$('#search').addEventListener('input', renderRows);
$('#filter').addEventListener('change', renderRows);

// ------------------------------------------------------------ page editor
let current = null;
const CFG_FIELDS = ['schemaType', 'datePublished', 'customSchema', 'headCode', 'bodyCode', 'footerCode', 'sitemapExclude', 'priority', 'changefreq'];

async function openPage(path) {
  showTab('editor');
  if (!path) return;
  try {
    current = await api('/api/page?path=' + encodeURIComponent(path));
  } catch (e) { return toast(e.message, true); }
  $('#edPick').value = path;
  $('#edTitle').textContent = path;
  $('#edPreview').href = PREVIEW_BASE + path;
  $('#edRich').href = 'https://search.google.com/test/rich-results?url=' + encodeURIComponent(current.meta.canonical || current.url);
  $$('[data-meta]').forEach((inp) => {
    const v = current.meta[inp.dataset.meta] || '';
    if (inp.tagName === 'SELECT' && v && ![...inp.options].some((o) => o.value === v)) inp.append(el('option', { value: v }, v));
    inp.value = v;
  });
  for (const k of CFG_FIELDS) {
    const inp = $('#c_' + k);
    if (inp.type === 'checkbox') inp.checked = !!current.config[k]; else inp.value = current.config[k] || '';
  }
  renderIssues(current.audit.issues);
  const i = current.info;
  $('#edFacts').textContent = `${i.words} words · ${i.imgs} images · H1: ${i.h1.join(' | ') || 'none'}`;
  $('#edTypes').textContent = i.schemaTypes.join(', ') || 'none';
  $('#edAuto').textContent = current.autoSchema.length ? JSON.stringify(current.autoSchema, null, 2) : 'No auto schema for this page (noindex or turned off).';
  updatePreview(); updateCounts(); checkJson();
}

function renderIssues(issues) {
  $('#edIssues').replaceChildren(...(issues.length ? issues.map((i) => el('li', { class: i.level }, i.msg)) : [el('li', { class: 'ok' }, 'No issues found')]));
}

function updatePreview() {
  const title = $('#m_title').value, desc = $('#m_description').value;
  const url = $('#m_canonical').value || (current && current.url) || '';
  $('#serpUrl').textContent = url.replace(/^https?:\/\//, '').replace(/\/$/, '').split('/').join(' › ');
  $('#serpTitle').textContent = title || '(no title)';
  $('#serpDesc').textContent = desc || 'Google will pick text from the page because there is no description.';
  const img = $('#m_ogimage').value;
  const prev = $('#ogPreview');
  prev.hidden = !img;
  if (img && prev.dataset.src !== img) { prev.dataset.src = img; prev.src = img; }
}

function updateCounts() {
  $$('.count[data-for]').forEach((c) => {
    const len = $('#' + c.dataset.for).value.length;
    c.textContent = len + ' chars';
    c.className = 'count ' + (len >= +c.dataset.min && len <= +c.dataset.max ? 'good' : len ? 'bad' : '');
  });
}

function checkJson() {
  const ta = $('#c_customSchema'), s = $('#jsonState');
  if (!ta.value.trim()) { ta.classList.remove('bad'); s.textContent = ''; return true; }
  try { JSON.parse(ta.value); ta.classList.remove('bad'); s.textContent = 'valid JSON'; s.className = 'count good'; return true; }
  catch (e) { ta.classList.add('bad'); s.textContent = 'invalid JSON'; s.className = 'count bad'; return false; }
}

$('#edBody').addEventListener('input', (e) => {
  if (e.target.id === 'c_customSchema') checkJson();
  updatePreview(); updateCounts();
});
$('#edPick').addEventListener('change', (e) => openPage(e.target.value));

$('#copySocial').addEventListener('click', () => {
  const t = $('#m_title').value, d = $('#m_description').value, c = $('#m_canonical').value;
  const fill = (k, v) => { const i = $(`[data-meta="${k}"]`); if (!i.value && v) i.value = v; };
  fill('og:title', t); fill('twitter:title', t);
  fill('og:description', d); fill('twitter:description', d);
  fill('og:url', c); fill('twitter:image', $('#m_ogimage').value);
  fill('twitter:card', 'summary_large_image');
  toast('Empty social fields filled. Click Save page to write them.');
});

$('#edSave').addEventListener('click', (e) => busy(e.target, async () => {
  if (!current) throw new Error('Choose a page first');
  if (!checkJson()) throw new Error('Fix the custom JSON-LD before saving');
  const meta = {};
  $$('[data-meta]').forEach((i) => (meta[i.dataset.meta] = i.value));
  const config = {};
  for (const k of CFG_FIELDS) { const i = $('#c_' + k); config[k] = i.type === 'checkbox' ? i.checked : i.value; }
  const r = await api('/api/page', { path: current.path, meta, config });
  toast(r.changed ? `Saved ${current.path}` : 'No changes to save');
  await openPage(current.path);
  loadPages();
}));

// ------------------------------------------------------------ settings
let settings = null;
async function loadSettings() {
  const data = await api('/api/settings');
  settings = data.settings;
  const s = settings, sc = s.schema;
  $('#g_head').value = s.globalCode.head; $('#g_bodyOpen').value = s.globalCode.bodyOpen; $('#g_footer').value = s.globalCode.footer;
  $('#s_enabled').checked = sc.enabled; $('#s_breadcrumbs').checked = sc.breadcrumbs;
  $('#s_siteUrl').value = s.siteUrl; $('#s_siteName').value = s.siteName;
  $('#s_orgName').value = sc.organization.name; $('#s_orgUrl').value = sc.organization.url; $('#s_orgLogo').value = sc.organization.logo;
  $('#s_authorName').value = sc.author.name; $('#s_authorUrl').value = sc.author.url;
  $('#s_articleFolders').value = sc.articleFolders.join(', ');
  $('#s_sections').value = JSON.stringify(sc.sections, null, 2);
  $('#s_pageTypes').value = JSON.stringify(sc.pageTypes, null, 2);
  $('#s_respectRobots').checked = s.sitemap.respectRobots;
  $('#s_exclude').value = s.sitemap.exclude.join('\n');
  $('#robotsTxt').value = data.robots;
}

function collectSettings() {
  const parse = (id, label) => { try { return JSON.parse($(id).value || '{}'); } catch { throw new Error(label + ' is not valid JSON'); } };
  const s = structuredClone(settings);
  s.globalCode = { head: $('#g_head').value, bodyOpen: $('#g_bodyOpen').value, footer: $('#g_footer').value };
  s.siteUrl = $('#s_siteUrl').value.trim().replace(/\/$/, ''); s.siteName = $('#s_siteName').value.trim();
  s.schema.enabled = $('#s_enabled').checked; s.schema.breadcrumbs = $('#s_breadcrumbs').checked;
  s.schema.organization = { ...s.schema.organization, name: $('#s_orgName').value, url: $('#s_orgUrl').value, logo: $('#s_orgLogo').value };
  s.schema.author = { name: $('#s_authorName').value, url: $('#s_authorUrl').value };
  s.schema.articleFolders = $('#s_articleFolders').value.split(',').map((x) => x.trim()).filter(Boolean);
  s.schema.sections = parse('#s_sections', 'Breadcrumb sections');
  s.schema.pageTypes = parse('#s_pageTypes', 'Page types');
  s.sitemap = { respectRobots: $('#s_respectRobots').checked, exclude: $('#s_exclude').value.split('\n').map((x) => x.trim()).filter(Boolean) };
  return s;
}

async function applyAll() {
  const r = await api('/api/apply-all', {});
  toast(`Applied to all pages: ${r.changed} file(s) updated` + (r.errors.length ? `, ${r.errors.length} error(s): ${r.errors[0]}` : ''), !!r.errors.length);
  loadPages();
}

$$('[data-save-settings]').forEach((b) => b.addEventListener('click', () => busy(b, async () => {
  await api('/api/settings', collectSettings());
  await loadSettings();
  await applyAll();
})));
$$('[data-save-settings-only]').forEach((b) => b.addEventListener('click', () => busy(b, async () => {
  await api('/api/settings', collectSettings());
  await loadSettings();
  toast('Sitemap rules saved');
  loadSitemap();
})));
$('#applyAll').addEventListener('click', (e) => {
  if (!confirm('Write code boxes and auto schema into every page now?')) return;
  busy(e.target, applyAll);
});

// ------------------------------------------------------------ sitemap & robots
async function loadSitemap() {
  try {
    const d = await api('/api/sitemap');
    $('#smStats').textContent = `${d.count} URLs will be listed (current sitemap.xml has ${d.currentCount}). ${d.added.length} added, ${d.removed.length} removed.`;
    $('#smDiff').replaceChildren(
      ...d.added.map((u) => el('div', { style: 'color:var(--ok)' }, '+ ' + u)),
      ...d.removed.map((u) => el('div', { style: 'color:var(--err)' }, '− ' + u)),
    );
    if (!d.added.length && !d.removed.length) $('#smDiff').textContent = 'Same URLs as the current file.';
    $('#smSkipped').replaceChildren(...d.skipped.map((s) => el('div', {}, el('code', {}, s.path), ' — ', s.why)));
    $('#smXml').textContent = d.xml;
  } catch (e) { toast(e.message, true); }
}
$('#smRefresh').addEventListener('click', (e) => busy(e.target, loadSitemap));
$('#smWrite').addEventListener('click', (e) => busy(e.target, async () => {
  const r = await api('/api/sitemap', {});
  toast(`sitemap.xml written with ${r.count} URLs`);
  loadSitemap();
}));
$('#robotsSave').addEventListener('click', (e) => busy(e.target, async () => {
  await api('/api/robots', { text: $('#robotsTxt').value });
  toast('robots.txt saved');
}));

// ------------------------------------------------------------ account
let authState = {};
api('/api/auth').then((s) => {
  authState = s;
  $('#whoami').textContent = s.user ? 'Signed in as ' + s.user : '';
  if (!s.canChangePassword) $('#changePw').hidden = true;
  $('#modeNote').textContent = s.mode === 'live'
    ? 'Live: every save is committed to GitHub and goes live in about 1–2 minutes.'
    : 'Local: changes are saved to the files on this computer.';
}).catch(() => {});
$('#logout').addEventListener('click', async () => {
  await api('/api/logout', {});
  location.replace('login.html');
});
$('#changePw').addEventListener('click', async () => {
  const current = prompt('Current password:');
  if (!current) return;
  const username = prompt('Username (leave as is to keep it):', $('#whoami').textContent.replace('Signed in as ', ''));
  if (!username) return;
  const password = prompt('New password (at least 8 characters):');
  if (!password) return;
  if (prompt('Type the new password again:') !== password) return toast('Passwords did not match. Nothing changed.', true);
  try {
    await api('/api/password', { current, password, username });
    toast('Login updated');
    $('#whoami').textContent = 'Signed in as ' + username;
  } catch (e) { toast(e.message, true); }
});

// ------------------------------------------------------------ boot
loadPages().catch((e) => toast(e.message, true));
loadSettings().catch((e) => toast(e.message, true));
