// Command-line version of "Apply to all pages" + "Write sitemap.xml" (local files).
// Run after adding or editing pages by hand:  node seo-admin/apply.mjs
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as seo from '../api/_seo/lib.mjs';
import { FsStore } from '../api/_seo/store.mjs';

const store = new FsStore(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'));
store.begin();
seo.useStore(store);
const r = seo.applyAll(seo.loadConfig());
console.log(`Pages updated: ${r.changed}`);
r.errors.forEach((e) => console.log('  error:', e));
console.log(`sitemap.xml written with ${seo.writeSitemap(seo.loadConfig())} URLs`);
