/**
 * Post-build script — runs after `vite build`:
 *  1. Copies all static asset directories and files to dist/
 *  2. Injects Schema.org ItemList + noscript product fallback into dist/catalog.html
 *  3. Generates dist/sitemap.xml and dist/robots.txt
 *  4. Generates dist/share/{id}.html — OG-rich share pages for WhatsApp/social previews
 */
import { readFileSync, writeFileSync, copyFileSync, existsSync,
         mkdirSync, readdirSync, statSync } from 'fs';
import { fileURLToPath, pathToFileURL } from 'url';
import { dirname, join } from 'path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const DIST = join(ROOT, 'dist');
const BASE_URL = 'https://ledlink.co.il';

// ── 1. Copy static assets that Vite doesn't know about ──────────────────────

function copyRecursive(src, dest) {
  if (!existsSync(src)) return;
  const stat = statSync(src);
  if (stat.isDirectory()) {
    mkdirSync(dest, { recursive: true });
    for (const entry of readdirSync(src)) {
      copyRecursive(join(src, entry), join(dest, entry));
    }
  } else {
    copyFileSync(src, dest);
  }
}

function copyDir(name) {
  const src = join(ROOT, name);
  const dest = join(DIST, name);
  if (!existsSync(src)) return;
  copyRecursive(src, dest);
  console.log(`generate-static: copied  /${name}  →  dist/${name}`);
}

function copyFile(name) {
  const src = join(ROOT, name);
  const dest = join(DIST, name);
  if (!existsSync(src)) return;
  copyFileSync(src, dest);
  console.log(`generate-static: copied  ${name}  →  dist/${name}`);
}

// Image + asset directories
copyDir('product-images');   // תמונות מוצר עם רקע מוסר (cutout-product-images.mjs)
copyDir('strips');
copyDir('projects');
copyDir('DATASHEET');
copyDir('datasheets');
copyDir('fonts');        // self-hosted Heebo + IBM Plex Mono (OFL) — see <head> of each page
// libs/ (CDN fallbacks) removed — tools.html is now Vite-built, no CDN deps needed

// Root-level static files
for (const f of [
  'manifest.json', 'CNAME', 'hero.jpg', 'hero.webp',
  'a11y-widget.js', 'products_data.js', 'datasheets_data.js',
  'llms.txt', 'logo.png', 'favicon.ico', 'apple-touch-icon.png',
]) copyFile(f);

// Static HTML pages (served as-is; not Vite-built)
// Note: tools.html is now Vite-built — do NOT copy it here
for (const f of [
  '404.html',
  'about.html', 'faq.html',
  'takanon.html', 'privacy.html', 'accessibility.html',
]) copyFile(f);

// ── 2. Load products ─────────────────────────────────────────────────────────

function loadProducts(filename) {
  const src = readFileSync(join(ROOT, filename), 'utf8');
  const stripped = src.replace(/^export\s+default\s+\S+\s*;?\s*$/gm, '');
  const fn = new Function('window', stripped + '\nreturn window.__PRODUCTS__;');
  return fn({}) || [];
}

// Use the combined file (373 base + 245 lighting) when it exists, else fall back
const withLighting = join(ROOT, 'products_data_with_lighting.js');
const products = existsSync(withLighting)
  ? loadProducts('products_data_with_lighting.js')
  : loadProducts('products_data.js');

if (!Array.isArray(products) || products.length === 0) {
  console.error('generate-static: could not load products');
  process.exit(1);
}

// The guides React app's own data module (plain ESM, no JSX)
const { GUIDES } = await import(pathToFileURL(join(ROOT, 'src/guides/data.js')).href);
const { TOOL_INFO } = await import(pathToFileURL(join(ROOT, 'src/tools/toolInfo.js')).href);
const { PROFILE_PAGES, PROFILE_SPECS, PROFILE_MODEL } = await import(pathToFileURL(join(ROOT, 'src/profiles/data.js')).href);

// datasheets_data.js: `const PRODUCT_DATASHEETS = {...}; export default PRODUCT_DATASHEETS;`
// Same lookup order as ProductModal.jsx: by product.id first, then product.name.
const datasheetsSrc = readFileSync(join(ROOT, 'datasheets_data.js'), 'utf8')
  .replace(/^export\s+default\s+\S+\s*;?\s*$/gm, '');
const datasheets = new Function(datasheetsSrc + '\nreturn PRODUCT_DATASHEETS;')();

// אותו סינון כמו בקטלוג: לינק לקובץ שאינו קיים מחזיר 404, וגרוע מהיעדר
// לינק. הדפים הסטטיים משרתים גם את מנועי החיפוש, ולכן חשוב שלא יפרסמו
// הפניות שבורות.
const existingFiles = new Set(
  ['datasheets', 'DATASHEET']
    .filter(dir => existsSync(join(ROOT, dir)))
    .flatMap(dir => readdirSync(join(ROOT, dir)).map(f => dir + '/' + f))
);

function datasheetsFor(p) {
  const list = datasheets[p.id] || datasheets[p.name] || [];
  return list.filter(d => existingFiles.has(d.file));
}

function cleanName(s) {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
          .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ');
}

// Canonical own-site URL for a product — never points off-domain (e.g. supplier sites),
// so every product gets a real, unique, crawlable page under our own domain.
function canonicalUrl(p) {
  return `${BASE_URL}/product/${p.id}/`;
}

function imageUrl(p) {
  if (!p.img) return `${BASE_URL}/hero.webp`;
  return p.img.startsWith('http') ? p.img : `${BASE_URL}/${p.img}`;
}

// ── 3. Schema.org ItemList (all products) ────────────────────────────────────

// Each product has its own page carrying the full Product schema, so the
// catalog only needs a summary ItemList pointing at those pages (Google's
// recommended pattern for list pages) instead of 500+ inline Product objects.
const itemListSchema = {
  '@context': 'https://schema.org',
  '@type': 'ItemList',
  name: 'קטלוג מוצרי LEDLink',
  numberOfItems: products.length,
  itemListElement: products.map((p, i) => ({
    '@type': 'ListItem',
    position: i + 1,
    url: canonicalUrl(p),
    name: cleanName(p.name)
  }))
};

const schemaBlock =
  `<script type="application/ld+json">\n${JSON.stringify(itemListSchema)}\n</script>`;

// ── 4. Noscript fallback (all products) ──────────────────────────────────────

const byCategory = {};
for (const p of products) {
  const cat = p.category || 'אחר';
  if (!byCategory[cat]) byCategory[cat] = [];
  byCategory[cat].push(p);
}

let noscriptHtml = '<noscript><div id="static-catalog" style="font-family:sans-serif;direction:rtl;padding:16px">';
noscriptHtml += '<h1 style="font-size:22px;font-weight:900">LEDLink — קטלוג רכיבי LED</h1>';
for (const [cat, items] of Object.entries(byCategory)) {
  noscriptHtml += `<h2 style="font-size:18px;margin-top:24px">${cat}</h2><ul>`;
  for (const p of items) {
    const name = cleanName(p.name);
    // p.url is the old WordPress slug (404s on this site) — link our own product page
    const link = `<a href="${canonicalUrl(p)}">${escHtml(name)}</a>`;
    noscriptHtml += `<li>${link}</li>`;
  }
  noscriptHtml += '</ul>';
}
noscriptHtml += '</div></noscript>';

// ── 5. Patch dist/catalog.html ───────────────────────────────────────────────

const htmlPath = join(DIST, 'catalog.html');
let html = readFileSync(htmlPath, 'utf8');

html = html.replace(
  '<!-- Per-product Product schema injected here by generate-static.mjs at build time -->',
  schemaBlock
);
html = html.replace(
  /<div id="root">\s*<!--[^>]*-->\s*<\/div>/,
  `<div id="root">${noscriptHtml}</div>`
);

// Inject preload for the first LCP image (first product of the default tab)
const DEFAULT_TAB = 'דרייברים';
const firstLcp = products.find(p => p.category === DEFAULT_TAB && p.img);
if (firstLcp) {
  const preloadTag = `  <link rel="preload" as="image" href="/${firstLcp.img}" fetchpriority="high">`;
  html = html.replace('</head>', `${preloadTag}\n</head>`);
}

writeFileSync(htmlPath, html, 'utf8');
console.log(`generate-static: schema (${products.length} products) + noscript  →  dist/catalog.html`);
if (firstLcp) console.log(`generate-static: LCP preload injected → /${firstLcp.img}`);

// ── 6. sitemap.xml ───────────────────────────────────────────────────────────

const today = new Date().toISOString().slice(0, 10);

const sitemapStatic = [
  { loc: `${BASE_URL}/`,             priority: '1.0', changefreq: 'weekly'  },
  { loc: `${BASE_URL}/catalog.html`, priority: '0.9', changefreq: 'daily'   },
  { loc: `${BASE_URL}/tools.html`,   priority: '0.7', changefreq: 'monthly' },
  { loc: `${BASE_URL}/guides.html`,  priority: '0.6', changefreq: 'monthly' },
  { loc: `${BASE_URL}/about.html`,   priority: '0.5', changefreq: 'yearly'  },
  { loc: `${BASE_URL}/faq.html`,     priority: '0.5', changefreq: 'monthly' },
  { loc: `${BASE_URL}/kitchen-led-lighting/`, priority: '0.8', changefreq: 'monthly' },
];
// Product pages don't have a real per-product last-modified date to report —
// stamping all ~700 of them with today's build date is a false-freshness
// signal search engines flag as suspicious. Omit <lastmod> for those; keep it
// only on the handful of static pages where "today" is a reasonable proxy.
const sitemapProducts = products
  .map(p => ({ loc: canonicalUrl(p), priority: '0.8', changefreq: 'monthly' }));

const sitemapGuides = GUIDES
  .map(g => ({ loc: `${BASE_URL}/guides/${g.slug}/`, priority: '0.7', changefreq: 'monthly' }));

const profilePageUrl = pg => `${BASE_URL}/profiles/${pg.slug ? pg.slug + '/' : ''}`;
const sitemapProfiles = PROFILE_PAGES
  .map(pg => ({ loc: profilePageUrl(pg), priority: pg.slug ? '0.8' : '0.9', changefreq: 'monthly' }));

const sitemapAll = [
  ...sitemapStatic.map(u => ({ ...u, lastmod: today })),
  ...sitemapProfiles,
  ...sitemapGuides,
  ...sitemapProducts,
];
const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapAll.map(u => `  <url>
    <loc>${u.loc}</loc>
${u.lastmod ? `    <lastmod>${u.lastmod}</lastmod>\n` : ''}    <changefreq>${u.changefreq}</changefreq>
    <priority>${u.priority}</priority>
  </url>`).join('\n')}
</urlset>`;

writeFileSync(join(DIST, 'sitemap.xml'), sitemapXml, 'utf8');
console.log(`generate-static: sitemap.xml  →  ${sitemapAll.length} URLs`);

function escHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ── 7. Per-product pages (dist/product/{id}/index.html) ─────────────────────
// Real, individually-indexable pages — each with its own Product +
// BreadcrumbList schema, a descriptive title/description, a spec table,
// related-product links and the site header/footer, so every page stands on
// its own for search engines and AI crawlers (which don't run the catalog JS).

const productDir = join(DIST, 'product');
const WA_NUMBER  = '97286326059';

const CATEGORY_INFO = {
  'פרופילים': {
    blurb: 'פרופילי האלומיניום של LEDLink מיוצרים במפעל שלנו ברחובות ונחתכים לפי מידה עד 6 מטר, בשחור, בלבן או בכל גוון RAL. הפרופיל מפזר את החום מהסטריפ, מאריך את חייו ומסתיר את נקודות האור מאחורי כיסוי אחיד.',
    links: [['פרופילי אלומיניום ל-LED — כל הדגמים', '/profiles/'], ['איזה פרופיל LED מתאים לאיזה חלל?', '/guides/led-profile-by-room/'], ['התקנת פרופיל שקוע גבס — צעד אחר צעד', '/guides/drywall-led-profile-installation/'], ['מחשבון פרופיל LED', '/tools.html?tool=linear']],
    tail: 'ייצור וחיתוך לפי מידה ברחובות, משלוח לכל הארץ.',
  },
  'סטריפ LED': {
    blurb: 'סטריפ LED מקצועי לתאורה ארכיטקטונית ולתאורת פנים וחוץ. לבחירת ספק כוח מתאים חשבו את ההספק הכולל (אורך × הספק למטר) והוסיפו מרווח ביטחון של 20% לפחות.',
    links: [['מחשבון ספק כוח', '/tools.html?tool=power'], ['מחשבון מפל מתח', '/tools.html?tool=voltage'], ['איך מחשבים הספק לסטריפ LED?', '/guides/led-strip-power-calculation/'], ['IP44 / IP65 / IP67 — איזה דירוג לאיזה חלל?', '/guides/ip-rating-guide/']],
    tail: 'ייעוץ טכני ללא עלות ומשלוח לכל הארץ.',
  },
  'דרייברים': {
    blurb: 'דרייבר (ספק כוח) ממיר את מתח הרשת למתח קבוע (CV) עבור סטריפ LED, או לזרם קבוע (CC) עבור גופי תאורה ומודולים. מומלץ לבחור דרייבר שההספק שלו גבוה ב-20% לפחות מהעומס בפועל.',
    links: [['מחשבון ספק כוח', '/tools.html?tool=power'], ['מחשבון מפל מתח', '/tools.html?tool=voltage'], ['איך מחשבים הספק לסטריפ LED?', '/guides/led-strip-power-calculation/']],
    tail: 'ייעוץ טכני ללא עלות ומשלוח לכל הארץ.',
  },
  'גופי תאורה': {
    blurb: 'גופי תאורה מקצועיים לפרויקטים של מגורים, משרדים ומסחר. צוות LEDLink ישמח לעזור בתכנון התאורה ובבחירת הגוף המתאים לחלל.',
    links: [['מחשבון לומן לחלל', '/tools.html?tool=lumen'], ['גוון אור 2700K, 3000K או 4000K?', '/guides/color-temperature-guide/']],
    tail: 'ייעוץ תאורה ללא עלות ומשלוח לכל הארץ.',
  },
};

const hasHebrew = s => /[֐-׿]/.test(s);

// Visible product name. Profiles are named by bare model number ("1013") and
// drivers by the supplier's Latin code ("BRICK060"); prefix them with what the
// product actually is so the title/H1 match what people search for.
function displayName(p) {
  let n = cleanName(p.name).replace(/\bALIMENTATORE\b\s*/gi, '').replace(/\s+/g, ' ').trim();
  if (p.category === 'פרופילים' && !n.includes('פרופיל')) n = `פרופיל אלומיניום LED ${n}`;
  else if (p.category === 'דרייברים' && !hasHebrew(n)) {
    const isControl = /INTERFACE|TRANSMITTER|REPEATER|SENSORE|PIR|TIMER|REMOTE/i.test(n);
    n = `${isControl ? 'בקר LED' : 'דרייבר LED'} ${n}`;
  }
  return n;
}

// Label unlabelled desc fragments ("24V", "IP20", "3000K") by their shape.
function guessLabel(v) {
  if (/^IP\d+/i.test(v))                 return 'דרגת הגנה';
  if (/lm\/w/i.test(v))                  return 'יעילות אורית';
  if (/lm(\/m)?$/i.test(v))              return 'שטף אור';
  if (/W(\/m)?$/i.test(v))               return 'הספק';
  if (/^\d+(\.\d+)?\s*V(DC|AC)?$/i.test(v)) return 'מתח';
  if (/\d{4}K/.test(v))                  return 'גוון אור';
  if (/°$/.test(v))                      return 'זווית פיזור';
  if (/אורך/.test(v))                    return 'אורך';
  return 'מאפיין';
}

const OUTPUT_MODE = { CV: 'מתח קבוע (CV)', CC: 'זרם קבוע (CC)', DALI: 'DALI' };
// Same mapping as src/catalog/utils/driverMeta.js, so the product page and the
// catalog show the same input range.
const INPUT_VOLTAGE = { '110V': 'AC 220-240V', '230V': 'AC 220-240V', '100÷250V AC': 'AC 100-250V' };

// Normalised [label, value] spec rows from whichever fields the product has.
function specRows(p) {
  const rows = [];
  const seen = new Set();
  const add = (label, value) => {
    value = String(value || '').trim();
    if (!value || seen.has(label + value)) return;
    seen.add(label + value);
    rows.push([label, value]);
  };

  if (p.sku) add('מק"ט', p.sku);

  if (p.desc) {
    for (const part of cleanName(p.desc).split('|').map(s => s.trim()).filter(Boolean)) {
      const m = part.match(/^([^:]{1,20}):\s*(.+)$/);
      if (m) add(m[1].trim() === 'מקט' ? 'מק"ט' : m[1].trim(), m[2]);
      else if (p.category === 'פרופילים' && hasHebrew(part) && !/צבע|אורך/.test(part)) add('סוג', part);
      else {
        const label = guessLabel(part);
        add(label, label === 'אורך' ? part.replace(/^אורך\s*(יחידה)?\s*/, '') : part);
      }
    }
  }

  const s = p.specs || {};
  if (s.power)       add('הספק', s.power);
  if (s.outputMode)  add('סוג יציאה', OUTPUT_MODE[s.outputMode] || s.outputMode);
  if (s.voltage)     /MA$/i.test(s.voltage) ? add('זרם יציאה', s.voltage.replace(/MA$/i, 'mA'))
                                            : add(p.category === 'דרייברים' ? 'מתח יציאה' : 'מתח', s.voltage);
  if (s.inputVoltage && p.category === 'דרייברים') add('מתח כניסה', INPUT_VOLTAGE[s.inputVoltage] || s.inputVoltage);
  if (s.ip)          add('דרגת הגנה', s.ip);
  if (Array.isArray(s.dimming) && s.dimming.length) add('עמעום ושליטה', s.dimming.join(', '));
  if (p.cri)         add('CRI', `${p.cri}+`);

  for (const [k, v] of Object.entries(p.extractedSpecs || {})) {
    if (!rows.some(r => r[1] === String(v).trim())) add(k, v);
  }

  // Drop generic rows whose value already appears under a real label.
  const labelled = new Set(rows.filter(r => r[0] !== 'מאפיין').map(r => r[1]));
  return rows.filter(r => r[0] !== 'מאפיין' || !labelled.has(r[1]));
}

function skuFor(p, rows) {
  if (p.sku) return p.sku;
  const r = rows.find(r => r[0] === 'מק"ט');
  if (r) return r[1];
  const name = cleanName(p.name);
  if (name.includes('—')) return name.split('—').pop().trim();
  // QLT driver ids are the model code (qlt-th24030u → TH24030U) — more reliable
  // than the display name, which is sometimes shared between two models.
  if (p.category === 'דרייברים' && p.id.startsWith('qlt-')) return p.id.slice(4).toUpperCase();
  return p.category === 'דרייברים' ? name.split(' ')[0] : null;
}

// Title suffix for drivers, whose names carry no specs ("BRICK060").
function titleSpecs(p) {
  if (p.category !== 'דרייברים') return '';
  const s = p.specs || {};
  const bits = [s.power, s.outputMode === 'CV' || s.outputMode === 'CC' ? s.outputMode : '',
                s.voltage && /MA$/i.test(s.voltage) ? s.voltage.replace(/MA$/i, 'mA') : s.voltage, s.ip]
    .filter(Boolean);
  return bits.length ? ` — ${bits.join(' ')}` : '';
}

function metaDescription(p, name, rows) {
  const info = CATEGORY_INFO[p.category] || CATEGORY_INFO['גופי תאורה'];
  const specs = rows.filter(r => r[0] !== 'מק"ט' && r[0] !== 'מתח כניסה').slice(0, 4).map(r => r[1]).join(', ');
  let d = `${name} מבית LEDLink${specs ? ` — ${specs}` : ''}. ${info.tail}`;
  if (d.length > 160) d = d.slice(0, 157).replace(/[\s,—-]+\S*$/, '') + '…';
  return d;
}

// Up to 6 products from the same category, most similar first: same variant
// family, then same sub-category / family / output mode. Stable, so builds
// are reproducible.
function relatedProducts(p) {
  const score = q =>
    (p.variantFamily && q.variantFamily === p.variantFamily ? 8 : 0) +
    (p.subCategory && q.subCategory === p.subCategory ? 4 : 0) +
    (p.family && q.family === p.family ? 2 : 0) +
    (p.specs?.outputMode && q.specs?.outputMode === p.specs.outputMode ? 1 : 0);
  return products
    .filter(q => q.id !== p.id && q.category === p.category)
    .map((q, i) => ({ q, s: score(q), i }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, 6)
    .map(x => x.q);
}

// Titles must be unique; variants with identical names get their SKU appended.
const titleCounts = {};
for (const p of products) {
  const t = displayName(p) + titleSpecs(p);
  titleCounts[t] = (titleCounts[t] || 0) + 1;
}

// Shared by the static product and guide pages.
const SITE_CSS = `
  *{box-sizing:border-box}
  body{font-family:'Heebo',Arial,sans-serif;direction:rtl;background:#F4F4F0;color:#1C1C1C;margin:0;line-height:1.6}
  a{color:inherit}
  .nav{background:#1A1A1A;padding:0 16px}
  .nav-in{max-width:1100px;margin:0 auto;height:60px;display:flex;align-items:center;justify-content:space-between;gap:16px}
  .logo{direction:ltr;text-decoration:none;font-size:22px;white-space:nowrap}
  .logo b{color:#E8A020;font-weight:900}.logo span{color:#fff;font-weight:300}
  .nav-links{display:flex;gap:20px;overflow-x:auto}
  .nav-links a{color:#AAA;text-decoration:none;font-size:14px;font-weight:500;white-space:nowrap}
  .nav-links a:hover{color:#E8A020}
  main{max-width:1100px;margin:0 auto;padding:20px 16px 48px}
  .crumbs{font-size:13px;color:#777;margin-bottom:20px}
  .crumbs a{text-decoration:none;color:#777}.crumbs a:hover{color:#C4880A}
  .crumbs span{margin:0 6px;color:#BBB}
  .top{display:grid;grid-template-columns:1fr 1fr;gap:40px;align-items:start}
  .media{background:#fff;border:1px solid #E0DDD6;border-radius:12px;aspect-ratio:1/1;display:flex;align-items:center;justify-content:center;padding:24px}
  .media img{max-width:100%;max-height:100%;object-fit:contain}
  .cat{color:#C4880A;font-weight:700;font-size:13px;letter-spacing:.5px;margin-bottom:8px}
  h1{font-size:clamp(24px,3vw,34px);font-weight:800;line-height:1.25;margin:0 0 16px}
  table.specs{width:100%;border-collapse:collapse;background:#fff;border:1px solid #E0DDD6;border-radius:8px;overflow:hidden;font-size:14px;margin-bottom:20px}
  .specs th,.specs td{padding:10px 14px;text-align:right;border-bottom:1px solid #EEEBE4;vertical-align:top}
  .specs tr:last-child th,.specs tr:last-child td{border-bottom:0}
  .specs th{width:38%;color:#666;font-weight:600;background:#FAFAF7}
  .actions{display:flex;gap:12px;flex-wrap:wrap}
  .btn{display:inline-flex;align-items:center;justify-content:center;padding:12px 22px;border-radius:8px;font-weight:700;text-decoration:none;font-size:15px}
  .btn-wa{background:#E8A020;color:#1C1C1C}.btn-wa:hover{background:#C4880A}
  .btn-cat{border:1px solid #1C1C1C;color:#1C1C1C}
  h2{font-size:20px;font-weight:800;margin:40px 0 14px}
  .docs{display:flex;flex-direction:column;gap:8px;margin-top:20px}
  .docs a{padding:10px 14px;background:#fff;border:1px solid #E0DDD6;border-radius:6px;color:#C4880A;text-decoration:none;font-weight:600;font-size:14px}
  .about{background:#fff;border:1px solid #E0DDD6;border-radius:12px;padding:20px 24px;max-width:800px}
  .about p{margin:0 0 12px}
  .about ul{margin:0;padding-inline-start:20px}
  .about a{color:#C4880A;font-weight:600}
  .rel{display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:14px}
  .rel a{background:#fff;border:1px solid #E0DDD6;border-radius:10px;padding:12px;text-decoration:none;font-size:13px;font-weight:600;display:flex;flex-direction:column;gap:8px}
  .rel a:hover{border-color:#E8A020}
  .rel img{width:100%;aspect-ratio:1/1;object-fit:contain}
  footer{background:#1A1A1A;color:#AAA;font-size:14px;padding:32px 16px}
  .foot-in{max-width:1100px;margin:0 auto;display:flex;flex-wrap:wrap;gap:12px 32px;justify-content:space-between}
  footer a{color:#AAA;text-decoration:none}footer a:hover{color:#E8A020}
  footer strong{color:#fff}
  @media (max-width:760px){
    .top{grid-template-columns:1fr;gap:20px}
    .nav-links{gap:14px}.nav-links a{font-size:13px}
    .actions .btn{flex:1 1 100%}
  }
`;

const SITE_FONTS = `<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<!-- Fonts: self-hosted (/fonts/) — no round trip to Google -->
<link rel="preload" href="/fonts/heebo-hebrew.woff2" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="/fonts/heebo-latin.woff2" as="font" type="font/woff2" crossorigin>
<style>@font-face{font-family:'Heebo';font-style:normal;font-weight:100 900;font-display:swap;src:url(/fonts/heebo-hebrew.woff2) format('woff2');unicode-range:U+0307-0308, U+0590-05FF, U+200C-2010, U+20AA, U+25CC, U+FB1D-FB4F}@font-face{font-family:'Heebo';font-style:normal;font-weight:100 900;font-display:swap;src:url(/fonts/heebo-latin.woff2) format('woff2');unicode-range:U+0000-00FF, U+0131, U+0152-0153, U+02BB-02BC, U+02C6, U+02DA, U+02DC, U+0304, U+0308, U+0329, U+2000-206F, U+20AC, U+2122, U+2191, U+2193, U+2212, U+2215, U+FEFF, U+FFFD}</style>`;

// Google Analytics + lead tracking for every generated page (products, guides, /profiles/).
// Same deferred GA load as the hand-written pages, plus one capture-phase listener that reports
// every WhatsApp / phone link click as a GA4 event — the conversions Google Ads optimises for.
const SITE_TRACKING = `<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}window.addEventListener('load',function(){(window.requestIdleCallback||function(fn){setTimeout(fn,2000)})(function(){var s=document.createElement('script');s.async=1;s.src='https://www.googletagmanager.com/gtag/js?id=G-0EFYL6ZDMW';document.head.appendChild(s);gtag('js',new Date());gtag('config','G-0EFYL6ZDMW');})});</script>
<script>document.addEventListener('click',function(e){var a=e.target.closest&&e.target.closest('a[href]');if(!a)return;var h=a.getAttribute('href')||'',w=/wa\\.me\\/|api\\.whatsapp\\.com|^whatsapp:/.test(h);if(!w&&h.indexOf('tel:')!==0)return;gtag('event',w?'whatsapp_click':'phone_click',{link_location:a.getAttribute('data-track')||(a.classList.contains('wa-float')?'float':a.closest('footer')?'footer':a.closest('header,nav')?'header':'page'),product_id:a.getAttribute('data-product')||undefined,page_path:location.pathname});},true);</script>`;

const SITE_HEADER = `<header class="nav"><div class="nav-in">
  <a class="logo" href="/"><b>LED</b><span>LINK</span></a>
  <nav class="nav-links" aria-label="ניווט ראשי">
    <a href="/catalog.html">קטלוג</a>
    <a href="/tools.html">כלי תכנון</a>
    <a href="/guides.html">מדריכים</a>
    <a href="/about.html">אודות</a>
    <a href="/faq.html">שאלות נפוצות</a>
  </nav>
</div></header>`;

const SITE_FOOTER = `<footer><div class="foot-in">
  <div><strong>LEDLink</strong> · יצרן רכיבי תאורת LED מאז 2009 · יצירה 19, רחובות</div>
  <div><a href="tel:+97286326059">08-6326059</a> · <a href="mailto:office@ledlink.co.il">office@ledlink.co.il</a> · א׳–ה׳ <span dir="ltr">08:00–15:00</span></div>
  <div><a href="/profiles/">פרופילי אלומיניום ל-LED</a></div>
</div></footer>`;

// "</" inside JSON would close the <script> early
const ld = o => JSON.stringify(o).replace(/</g, '\\u003c');

function buildProductPage(p) {
  const url      = canonicalUrl(p);
  const info     = CATEGORY_INFO[p.category] || CATEGORY_INFO['גופי תאורה'];
  const name     = displayName(p);
  const rows     = specRows(p);
  const sku      = skuFor(p, rows);
  let   title    = name + titleSpecs(p);
  if (titleCounts[title] > 1 && sku && !title.split(/[\s—()]+/).includes(sku)) title += ` (${sku})`;
  const desc     = metaDescription(p, name, rows);
  const imgUrl   = imageUrl(p);
  const tabUrl   = `${BASE_URL}/catalog.html?tab=${encodeURIComponent(p.category)}`;
  const catalogLink = `${BASE_URL}/catalog.html?product=${encodeURIComponent(p.id)}`;
  const waText   = `שלום, אשמח להצעת מחיר על ${name}${sku ? ` (מק"ט ${sku})` : ''}\n${url}`;
  const waLink   = `https://wa.me/${WA_NUMBER}?text=${encodeURIComponent(waText)}`;
  const ds       = datasheetsFor(p);
  const related  = relatedProducts(p);

  const productSchema = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name,
    description: desc,
    image: imgUrl,
    brand: { '@type': 'Brand', name: 'LEDLink' },
    category: p.category,
    // Strips with no model code fall back to the catalog id, so every Product has a sku.
    sku: sku || p.id,
    url,
    ...(rows.length ? {
      additionalProperty: rows.filter(r => r[0] !== 'מק"ט')
        .map(([n, v]) => ({ '@type': 'PropertyValue', name: n, value: v }))
    } : {})
  };
  const breadcrumbSchema = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      ['דף הבית', `${BASE_URL}/`],
      ['קטלוג', `${BASE_URL}/catalog.html`],
      [p.category, tabUrl],
      [name, url],
    ].map(([n, item], i) => ({ '@type': 'ListItem', position: i + 1, name: n, item }))
  };

  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escHtml(title)} | LEDLink</title>
<meta name="description" content="${escHtml(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="product">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${escHtml(title)} | LEDLink">
<meta property="og:description" content="${escHtml(desc)}">
<meta property="og:image" content="${imgUrl}">
<meta property="og:locale" content="he_IL">
<meta property="og:site_name" content="LEDLink">
<meta name="twitter:card" content="summary_large_image">
<link rel="preload" as="image" href="${imgUrl}" fetchpriority="high">
${SITE_FONTS}
${SITE_TRACKING}
<script type="application/ld+json">${ld(productSchema)}</script>
<script type="application/ld+json">${ld(breadcrumbSchema)}</script>
<style>${SITE_CSS}</style>
</head>
<body>
${SITE_HEADER}
<main>
  <nav class="crumbs" aria-label="פירורי לחם">
    <a href="/">דף הבית</a><span>›</span><a href="/catalog.html">קטלוג</a><span>›</span><a href="${tabUrl}">${escHtml(p.category)}</a><span>›</span>${escHtml(name)}
  </nav>
  <div class="top">
    <div class="media"><img src="${imgUrl}" alt="${escHtml(name)}" fetchpriority="high"></div>
    <div>
      <div class="cat">${escHtml(p.category)}${p.subCategory ? ' · ' + escHtml(p.subCategory) : ''}</div>
      <h1>${escHtml(name)}</h1>
      ${rows.length ? `<table class="specs"><tbody>${rows.map(([l, v]) =>
        `<tr><th scope="row">${escHtml(l)}</th><td>${escHtml(v)}</td></tr>`).join('')}</tbody></table>` : ''}
      <div class="actions">
        <a class="btn btn-wa" href="${waLink}" target="_blank" rel="noopener">לקבלת הצעת מחיר בוואטסאפ</a>
        <a class="btn btn-cat" href="${catalogLink}">צפייה בקטלוג</a>
      </div>
      ${ds.length ? `<div class="docs">${ds.map(d =>
        `<a href="${BASE_URL}/${d.file}" target="_blank" rel="noopener">${escHtml(d.label)}</a>`).join('')}</div>` : ''}
    </div>
  </div>

  <h2>על ${escHtml(p.category)} של LEDLink</h2>
  <div class="about">
    <p>${escHtml(info.blurb)}</p>
    <ul>${info.links.map(([t, h]) => `<li><a href="${h}">${escHtml(t)}</a></li>`).join('')}</ul>
  </div>

  ${related.length ? `<h2>מוצרים דומים</h2>
  <div class="rel">${related.map(q => {
    const qn = displayName(q);
    return `<a href="${canonicalUrl(q)}"><img src="${imageUrl(q)}" alt="${escHtml(qn)}" loading="lazy" decoding="async">${escHtml(qn)}</a>`;
  }).join('')}</div>` : ''}
</main>
${SITE_FOOTER}
</body>
</html>`;
}

for (const p of products) {
  const dir = join(productDir, p.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), buildProductPage(p), 'utf8');
}
console.log(`generate-static: product pages  →  dist/product/  (${products.length} pages)`);

// Products removed from the catalog as duplicates: their /product/ URL was
// already public (sitemap, Google), so it redirects to the product that
// stays instead of turning into a 404. GitHub Pages has no server-side
// redirects — a meta refresh + canonical is what Google honours here.
const PRODUCT_REDIRECTS = {
  'qlt-th24030': 'qlt-th24030u',   // same driver, listed twice (2026-09)
};
// The old WordPress site used the bare model number as the product slug
// (/product/5213/). Google still has those indexed, so each LEDLink profile
// model gets a redirect from its old URL to its current page.
for (const p of products) {
  const m = /^ledlink-(\d+)$/.exec(p.id);
  if (m && !PRODUCT_REDIRECTS[m[1]]) PRODUCT_REDIRECTS[m[1]] = p.id;
}
function redirectPage(url, title) {
  return `<!DOCTYPE html>
<html lang="he" dir="rtl"><head><meta charset="UTF-8">
<meta http-equiv="refresh" content="0;url=${url}">
<link rel="canonical" href="${url}">
<meta name="robots" content="noindex">
<title>${escHtml(title)} | LEDLink</title>
</head><body><p><a href="${url}">${escHtml(title)}</a></p></body></html>`;
}
for (const [from, to] of Object.entries(PRODUCT_REDIRECTS)) {
  const target = products.find(p => p.id === to);
  if (!target) { console.warn(`generate-static: WARNING — redirect target ${to} not found`); continue; }
  const dir = join(productDir, from);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), redirectPage(canonicalUrl(target), displayName(target)), 'utf8');
}

// ── 7a-2. Legacy URLs that Search Console reports as 404 ────────────────────
// Pages of the old WordPress site and products removed from the catalog.
// Each one points at the closest page that still exists: the same model in
// another colour, the replacing product, or its catalog category.
// A path ending in "/" becomes {path}/index.html; any other path is written
// as-is. Query strings (/shop/?filter_…) are served by the same file.
const CAT = tab => `/catalog.html?tab=${encodeURIComponent(tab)}`;
const T_PROFILES = CAT('פרופילים'), T_STRIPS = CAT('סטריפ LED');
const T_DRIVERS = CAT('דרייברים'), T_LIGHTING = CAT('גופי תאורה');
const P = id => `/product/${id}/`;

const LEGACY_REDIRECTS = {
  // Old WordPress pages
  '/home.html': '/',
  '/author/ledlink-admin/': '/',
  '/shop/': '/catalog.html',
  '/shop/page/2/': '/catalog.html',
  '/lighting.html': T_LIGHTING,
  '/product/argo/feed/': '/catalog.html',
  '/product-category/גופי-תאורה/ליניארים/': T_LIGHTING,
  '/product-category/גופי-תאורה/תאורה/': T_LIGHTING,
  '/product-category/רכיבים/אינטרפייס-עמעום/': T_DRIVERS,
  '/product-category/רכיבים/ממירים/': T_DRIVERS,
  '/product-category/רכיבים/power-supply/': T_DRIVERS,
  '/product-category/רכיבים/led-strip/': T_STRIPS,
  '/product-category/רכיבים/פרופיל-צמוד-תליה/': T_PROFILES,
  // Old WordPress products with a direct successor
  '/product/3535/': P('ledlink-3535p'),
  '/product/qlt-slim60/': P('qlt-slimbox60'),
  '/product/סטריפ-side-נאון/': P('ledlink-neon-side'),
  '/product/סטריפ-לד-15וואט/': P('ledlink-strip-15w'),
  '/product/סטריפ-לד-ip20-15w-24v-dob/': P('ledlink-strip-dob'),
  // Discontinued profiles and strips
  '/product/2010/': T_PROFILES, '/product/3020/': T_PROFILES,
  '/product/3540/': T_PROFILES, '/product/3030-פינתי/': T_PROFILES,
  '/product/טיובה-30/': T_PROFILES, '/product/קפיץ-לשקוע/': T_PROFILES,
  '/product/ledlink-2010/': T_PROFILES, '/product/ledlink-3020/': T_PROFILES,
  '/product/ledlink-irgul3528/': T_STRIPS, '/product/ledlink-strip-50w/': T_STRIPS,
  '/product/שרוול-סיליקום-לאיטום-10ממ/': T_STRIPS,
  // Old drivers (Mean Well / QLT models no longer listed)
  ...Object.fromEntries([
    'meanwell-50w', 'meanwell-75w-2', 'meanwell-150w', 'pbt200-dimmable-24v-triac',
    'qlt-200w-dali-push-1-10', 'qlt-60w-multicurrent-dali-push', 'qlt-brick-300w-ip65',
    'qlt-1250-2500ma-multicurrent-triac', 'qlt-driver-10-5w-constant-current-2',
  ].map(s => [P(s), T_DRIVERS])),
  // Old Qualiko fixtures
  ...Object.fromEntries([
    'beat', 'diagonal', 'floor', 'frame', 'logos', 'magnetic-linear-grille-lens',
    'neos', 'oblo', 'slide', 'snap', 'led-panel-60x60-120-dali',
  ].map(s => [P(s), T_LIGHTING])),
  // Lighting fixtures removed from the catalog: same model in another colour
  [P('ll-light-cl-60gu130bg-pendant')]: P('ll-light-cl-60gu130bg-tilt'),
  [P('ll-light-cl-60gu80wh-1')]: P('ll-light-cl-60gu80wh-2'),
  [P('ll-light-cl-m101-wh')]: P('ll-light-cl-m101-bk'),
  [P('ll-light-cl-m106-wh')]: P('ll-light-cl-m106-bk'),
  [P('ll-light-cl-upr-bz')]: P('ll-light-cl-upr-bg'),
  [P('ll-light-cl-upr-wh')]: P('ll-light-cl-upr-bg'),
  [P('ll-light-d66-wh-22w')]: P('ll-light-d66-bk'),
  [P('ll-light-d68-bk')]: P('ll-light-d68-wh-36w'),
  [P('ll-light-dl-2025-wh')]: P('ll-light-dl-2025-bk'),
  [P('ll-light-dl-2026-wh')]: P('ll-light-dl-2026-bk'),
  [P('ll-light-eb-es2222-bg')]: P('ll-light-eb-es2222-bk'),
  [P('ll-light-eb-es2222-wh')]: P('ll-light-eb-es2222-bk'),
  [P('ll-light-eb-es2322-wh')]: P('ll-light-eb-es2322-bk'),
  [P('ll-light-lh-rod50-wh')]: P('ll-light-lh-rod50-bk'),
  [P('ll-light-sd-r11-wh')]: P('ll-light-sd-r11-bk'),
  // …and with no remaining variant: the lighting category
  ...Object.fromEntries([
    'cl-40cob300bg-ww-pendant', 'cl-4rwh-ct', 'cl-50cob60wh-track', 'cl-60gu130wh-tilt',
    'cl-7rwh-ct', 'cl-eye5wh-ww-pendant', 'dl-2014-sh', 'dl-2014-w', 'dl-2023-bg', 'dl-2023-w',
    'dl-bb020wh-ct', 'dl-bb030wh-ct', 'dl-bb040wh-ct', 'dl-wl158-sh', 'eb-erc2206wh-kit',
    'hiline09s6wh', 'hiline18s6wh', 'hiprofile150wh-ww', 'lh-15027-bk', 'lh-7027-r5',
    'lh-7027bk-l3', 'lh-7027bk-r3', 'lh-7027bkbg-l3', 'lh-7027bkbg-l5', 'lh-7027bkbg-r3',
    'lh-7027whbg-l5', 'lh-7027whbg-r3', 'lh-deco50-wh', 'lh-eyu27-bg', 'lh-eyu27-wh',
    'lh-m49bk', 'lh-m50bk', 'lh-m51bk', 'lh-m53bk', 'lh-m6-1', 'lh-m6l-3', 'lh-m6r-3',
    'lh-rb27bb', 'lh-rb27bk', 'lh-style-1', 'lh-style-3', 'lh-tch27-bg', 'lh-tdh27-bg',
    'lh-vb3-bk', 'lh-vbb27bk', 'lh-vbb27rb', 'tk-50cob150wh', 'tk-62cob170wh', 'tk-94cob190wh',
    'tk-c10-bk-f', 'tk-c10-wh', 'tk-c20-wh-f', 'tk-ccc-bk', 'tk-ccc-wh', 'tk-cfl-bk',
    'tk-cll-wh', 'tk-clr-wh', 'tk-cmc-bk', 'tk-p08-bk', 'tk-p08-wh', 'tk-rfl-bk', 'tk-rll-wh',
    'tk-rlr-bk', 'tk-rmc-wh', 'tkm-55cob120wh-ww', 'tkm-aec-wh', 'tkm-atc-bk', 'tkm-ccc-bk',
    'tkm-ccc-wh', 'tkm-flat090wh-ww', 'tkm-flat122wh-ww', 'tkm-p150', 'tkm-rcc-wh',
    'wl-210bg-ct', 'wl-382l-lw-ct', 'wl-3832lw-ww', 'wl-804rc-lwbk-27', 'wl-804rc-lwwh-27',
  ].map(s => [P('ll-light-' + s), T_LIGHTING])),
};

const productIds = new Set(products.map(p => p.id));
let legacyCount = 0;
for (const [from, to] of Object.entries(LEGACY_REDIRECTS)) {
  const m = /^\/product\/([^/]+)\/$/.exec(to);
  if (m && !productIds.has(m[1])) { console.warn(`generate-static: WARNING — legacy redirect target ${to} not found`); continue; }
  const file = join(DIST, ...from.split('/').filter(Boolean), ...(from.endsWith('/') ? ['index.html'] : []));
  if (existsSync(file)) { console.warn(`generate-static: WARNING — ${from} already exists, redirect skipped`); continue; }
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, redirectPage(to, 'LEDLink'), 'utf8');
  legacyCount++;
}

// Old PDF links: GitHub Pages serves a .pdf path as a PDF, so a redirect page
// can't sit there. Where the datasheet still exists under a new name, the
// file is served at the old path too.
const LEGACY_PDFS = {
  '/datasheets/DS_MPI.pdf': 'MPL_MPI.pdf',
  '/datasheets/DS_PWMREP4.pdf': 'PWMREP4.pdf',
  '/wp-content/uploads/2022/10/3D2460.pdf': '3D.pdf',
  '/wp-content/uploads/2022/10/B24A.pdf': 'B24_IP65.pdf',
  '/wp-content/uploads/2022/10/DALI1102.pdf': 'DALI1103.pdf',
  '/wp-content/uploads/2022/10/H24I.pdf': 'H24_IP68.pdf',
  '/wp-content/uploads/2022/10/N2412L.pdf': 'N2412L.pdf',
  '/wp-content/uploads/2022/10/PBOXD2.pdf': 'PBOX.pdf',
  '/wp-content/uploads/2022/10/PUL.pdf': 'PUL.pdf',
  '/wp-content/uploads/2022/10/QBOXD.pdf': 'QBOX110.pdf',
  '/wp-content/uploads/2022/10/SLBOX.pdf': 'SLBOX.pdf',
  '/wp-content/uploads/2022/10/SLBOXD.pdf': 'SLBOXD.pdf',
  '/wp-content/uploads/2022/11/BRICK-1.pdf': 'BRICK.pdf',
  '/wp-content/uploads/2022/11/PDMC-2.pdf': 'PDMC.pdf',
};
for (const [from, name] of Object.entries(LEGACY_PDFS)) {
  const src = join(ROOT, 'datasheets', name);
  if (!existsSync(src)) { console.warn(`generate-static: WARNING — datasheet ${name} not found`); continue; }
  const dest = join(DIST, ...from.split('/').filter(Boolean));
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
  legacyCount++;
}
console.log(`generate-static: legacy redirects  →  ${legacyCount} old URLs`);

// ── 7b. Guide pages (dist/guides/{slug}/index.html) ─────────────────────────
// guides.html is a React app, so without JS (AI crawlers) it's an empty page
// and all guides share one URL. Each guide gets its own static page
// here, rendered from the same src/guides/data.js the React app uses.

const guideDir = join(DIST, 'guides');

// Guide links are written relative to the site root ("catalog.html?tab=…").
function siteHref(url) {
  if (/^https?:/.test(url)) return url;
  return '/' + url.replace(/^\//, '').split('?').map((part, i) => i ? part.replace(/ /g, '%20') : part).join('?');
}

// Same logic as src/guides/components/renderParagraph.jsx: link the first
// occurrence of each `word` in the paragraph.
function guideParagraph(text, links) {
  let parts = [escHtml(text)];
  for (const { word, url } of links || []) {
    const w = escHtml(word);
    parts = parts.flatMap(part => {
      if (part.startsWith('<a ')) return [part];
      const idx = part.indexOf(w);
      if (idx === -1) return [part];
      return [part.slice(0, idx), `<a href="${siteHref(url)}">${w}</a>`, part.slice(idx + w.length)];
    });
  }
  return parts.join('');
}

function guideBlock(b) {
  if (b.type === 'h')   return `<h2>${escHtml(b.text)}</h2>`;
  if (b.type === 'tip') return `<aside class="tip">${escHtml(b.text)}</aside>`;
  if (b.type === 'table') return `<div class="tbl"><table>
    <thead><tr>${b.headers.map(h => `<th scope="col">${escHtml(h)}</th>`).join('')}</tr></thead>
    <tbody>${b.rows.map(r => `<tr>${r.map(c => `<td>${escHtml(c)}</td>`).join('')}</tr>`).join('')}</tbody>
  </table></div>`;
  return `<p>${guideParagraph(b.text, b.links)}</p>`;
}

const guideUrl = g => `${BASE_URL}/guides/${g.slug}/`;

// Calculators that fit each guide, matched by what the guide is about.
function guideTools(g) {
  const t = g.title + ' ' + g.body.map(b => b.text || '').join(' ');
  const tools = [];
  if (/הספק|ספק|דרייבר/.test(t))  tools.push(['מחשבון ספק כוח', '/tools.html?tool=power']);
  if (/מפל מתח|מרחק/.test(t))    tools.push(['מחשבון מפל מתח', '/tools.html?tool=voltage']);
  if (/לומן|כמות האור|סלון|חלל/.test(t)) tools.push(['מחשבון לומן לחלל', '/tools.html?tool=lumen']);
  if (/פרופיל/.test(t))           tools.push(['מחשבון פרופיל LED', '/tools.html?tool=linear']);
  if (/גוון|K\b/.test(t))         tools.push(['מחשבון ביולוגי (אור מלנופי)', '/tools.html?tool=circadian']);
  return tools.slice(0, 3);
}

const GUIDE_CSS = `
  article{max-width:760px}
  .hero{border-radius:12px;overflow:hidden;aspect-ratio:21/9;background:#E0DDD6;margin-bottom:24px}
  .hero img{width:100%;height:100%;object-fit:cover;display:block}
  .meta{color:#777;font-size:13px;margin:-8px 0 24px}
  .lead{font-size:18px;color:#444;font-weight:500}
  article h2{font-size:21px;margin:32px 0 8px}
  article p{font-size:16px;color:#444;line-height:1.8;margin:0 0 14px}
  article p a{color:#C4880A;font-weight:600;text-underline-offset:3px}
  .tip{background:rgba(232,160,32,.08);border-right:4px solid #E8A020;border-radius:8px;padding:16px 20px;margin:24px 0;color:#444}
  .tbl{overflow-x:auto;margin:20px 0}
  .tbl table{width:100%;border-collapse:collapse;font-size:14px;background:#fff}
  .tbl th{background:#F4F4F0;border-bottom:2px solid #E8A020;padding:10px 14px;text-align:right;white-space:nowrap}
  .tbl td{padding:10px 14px;border-bottom:1px solid #E8E8E4;color:#444;vertical-align:top}
  .cta{background:#1A1A1A;border-radius:12px;padding:28px;text-align:center;margin:40px 0 0}
  .cta p{color:#fff !important;font-weight:700;font-size:18px;margin:0 0 16px}
  .cta .actions{justify-content:center}
  .cta .btn-cat{border-color:#fff;color:#fff}
  .more{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
  .more a{background:#fff;border:1px solid #E0DDD6;border-radius:10px;padding:14px 16px;text-decoration:none;font-weight:700;font-size:14px}
  .more a:hover{border-color:#E8A020}
  .more small{display:block;color:#999;font-weight:500;margin-bottom:4px}
`;

function buildGuidePage(g) {
  const url   = guideUrl(g);
  const desc  = g.excerpt;
  const tools = guideTools(g);
  const others = GUIDES.filter(o => o.slug !== g.slug);
  const waText = `שלום LEDLink, קראתי את המדריך "${g.title}" ואשמח לעזרה בתכנון התאורה שלי.`;

  const articleSchema = {
    '@context': 'https://schema.org',
    '@type': 'Article',
    headline: g.title,
    description: desc,
    image: g.img,
    inLanguage: 'he',
    url,
    mainEntityOfPage: url,
    articleSection: g.cat,
    author: { '@type': 'Organization', name: 'LEDLink', url: `${BASE_URL}/` },
    publisher: {
      '@type': 'Organization', name: 'LEDLink', url: `${BASE_URL}/`,
      logo: { '@type': 'ImageObject', url: `${BASE_URL}/logo.png` }
    }
  };
  const breadcrumbSchema = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      ['דף הבית', `${BASE_URL}/`],
      ['מדריכים', `${BASE_URL}/guides.html`],
      [g.title, url],
    ].map(([n, item], i) => ({ '@type': 'ListItem', position: i + 1, name: n, item }))
  };

  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escHtml(g.title)} | מדריכי LEDLink</title>
<meta name="description" content="${escHtml(desc)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="article">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${escHtml(g.title)}">
<meta property="og:description" content="${escHtml(desc)}">
<meta property="og:image" content="${g.img}">
<meta property="og:locale" content="he_IL">
<meta property="og:site_name" content="LEDLink">
<meta name="twitter:card" content="summary_large_image">
<link rel="preconnect" href="https://images.unsplash.com">
${SITE_FONTS}
${SITE_TRACKING}
<script type="application/ld+json">${ld(articleSchema)}</script>
<script type="application/ld+json">${ld(breadcrumbSchema)}</script>
<style>${SITE_CSS}${GUIDE_CSS}</style>
</head>
<body>
${SITE_HEADER}
<main>
  <nav class="crumbs" aria-label="פירורי לחם">
    <a href="/">דף הבית</a><span>›</span><a href="/guides.html">מדריכים</a><span>›</span>${escHtml(g.title)}
  </nav>
  <article>
    <div class="cat">${escHtml(g.cat)}</div>
    <h1>${escHtml(g.title)}</h1>
    <div class="meta">${escHtml(g.readTime)} קריאה · מאת צוות LEDLink</div>
    <div class="hero"><img src="${g.img}" alt="${escHtml(g.title)}" width="760" height="326" fetchpriority="high"></div>
    <p class="lead">${escHtml(desc)}</p>
    ${g.body.map(guideBlock).join('\n    ')}
    <div class="cta">
      <p>צריכים עזרה בתכנון? מהנדס התאורה שלנו יחזור אליכם תוך שעות.</p>
      <div class="actions">
        <a class="btn btn-wa" href="https://wa.me/${WA_NUMBER}?text=${encodeURIComponent(waText)}" target="_blank" rel="noopener">שליחת הודעה בוואטסאפ</a>
        ${g.catalogLink ? `<a class="btn btn-cat" href="${siteHref(g.catalogLink)}">${escHtml(g.catalogLabel || 'לקטלוג')}</a>` : ''}
      </div>
    </div>
  </article>

  ${tools.length ? `<h2>כלים שיעזרו לכם לחשב</h2>
  <div class="more">${tools.map(([t, h]) => `<a href="${h}"><small>מחשבון חינמי</small>${escHtml(t)}</a>`).join('')}</div>` : ''}

  <h2>מדריכים נוספים</h2>
  <div class="more">${others.map(o => `<a href="/guides/${o.slug}/"><small>${escHtml(o.cat)}</small>${escHtml(o.title)}</a>`).join('')}</div>
</main>
${SITE_FOOTER}
</body>
</html>`;
}

for (const g of GUIDES) {
  const dir = join(guideDir, g.slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), buildGuidePage(g), 'utf8');
}
console.log(`generate-static: guide pages  →  dist/guides/  (${GUIDES.length} pages)`);

// guides.html itself: static list of the guides inside #root, replaced by the
// React app on load — so crawlers without JS see real content and links.
{
  const p = join(DIST, 'guides.html');
  let html = readFileSync(p, 'utf8');
  const list = `<noscript><div style="font-family:sans-serif;direction:rtl;padding:16px;max-width:900px;margin:0 auto">` +
    `<h1>מדריכי תאורת LED</h1><ul>` +
    GUIDES.map(g => `<li><a href="/guides/${g.slug}/">${escHtml(g.title)}</a> — ${escHtml(g.excerpt)}</li>`).join('') +
    `</ul></div></noscript>`;
  const before = html;
  html = html.replace(/<div id="root">\s*<\/div>/, `<div id="root">${list}</div>`);
  if (html === before) console.warn('generate-static: WARNING — #root not found in dist/guides.html');
  writeFileSync(p, html, 'utf8');
  console.log('generate-static: guide list  →  dist/guides.html');
}

// ── 7b2. Profile content pages (dist/profiles/[{slug}/]index.html) ──────────
// Static landing pages for the profile search terms ("פרופיל שקוע גבס",
// "פרופילי אלומיניום ל-LED"). Copy lives in src/profiles/data.js; the model
// specs come from the DATASHEET/ pages.

const PROFILE_CSS = `
  .models{width:100%;border-collapse:collapse;font-size:14px;background:#fff}
  .models td:first-child{white-space:nowrap}
  .models img{width:56px;height:56px;object-fit:contain;vertical-align:middle;margin-inline-end:10px;background:#fff}
  .models a{color:#1C1C1C;font-weight:700;text-decoration:none}
  .models a:hover{color:#C4880A}
  .models .ds{color:#C4880A;font-weight:600;font-size:13px}
  .faq details{background:#fff;border:1px solid #E0DDD6;border-radius:10px;padding:14px 18px;margin-bottom:10px}
  .faq summary{font-weight:700;cursor:pointer}
  .faq details p{margin:10px 0 0}
`;

const dim = v => v ? `<bdi dir="ltr">${escHtml(v)}</bdi>` : '—';

function profileRows(ids) {
  return ids.map(id => products.find(p => p.id === id)).filter(Boolean).map(p => {
    const model = PROFILE_MODEL[p.id] || '';
    const sp    = PROFILE_SPECS[model] || {};
    const type  = (p.desc.split('|').map(x => x.trim()).find(x => /פרופיל|IP\d/.test(x)) || '').replace(/^פרופיל$/, 'פרופיל צמוד');
    const dsFile = `DATASHEET/LINK${model}.html`;
    const ds    = existsSync(join(ROOT, dsFile)) ? `<a class="ds" href="/${dsFile}">דף נתונים</a>` : '';
    return `<tr>
      <td><a href="/product/${p.id}/"><img src="${imageUrl(p)}" alt="${escHtml(displayName(p))}" width="56" height="56" loading="lazy" decoding="async">${escHtml(displayName(p))}</a></td>
      <td>${escHtml(type)}</td>
      <td>${sp.w ? `${dim(sp.w)} × ${dim(sp.h)} מ"מ` : '—'}</td>
      <td>${dim(sp.power)}</td>
      <td>${dim(sp.lm)}</td>
      <td>${ds}</td>
    </tr>`;
  }).join('\n');
}

function buildProfilePage(pg) {
  const url    = profilePageUrl(pg);
  const ids    = pg.products === 'all'
    ? products.filter(p => p.category === 'פרופילים' && PROFILE_MODEL[p.id]).map(p => p.id)
    : pg.products;
  const items  = ids.map(id => products.find(p => p.id === id)).filter(Boolean);
  const others = PROFILE_PAGES.filter(o => o.slug !== pg.slug);
  const waText = `שלום LEDLink, אשמח לעזרה בבחירת ${pg.title}.\n${url}`;
  const ogImg  = items[0] ? imageUrl(items[0]) : `${BASE_URL}/hero.webp`;

  const crumbs = [['דף הבית', `${BASE_URL}/`]];
  if (pg.slug) crumbs.push(['פרופילי אלומיניום ל-LED', profilePageUrl(PROFILE_PAGES[0])]);
  crumbs.push([pg.title, url]);

  const schemas = [
    {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: pg.title,
      description: pg.excerpt,
      url,
      inLanguage: 'he',
      isPartOf: { '@type': 'WebSite', name: 'LEDLink', url: `${BASE_URL}/` },
      publisher: { '@type': 'Organization', name: 'LEDLink', url: `${BASE_URL}/` },
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: items.length,
        itemListElement: items.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: canonicalUrl(p), name: displayName(p) })),
      },
    },
    {
      '@context': 'https://schema.org',
      '@type': 'FAQPage',
      mainEntity: pg.faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })),
    },
    {
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: crumbs.map(([n, item], i) => ({ '@type': 'ListItem', position: i + 1, name: n, item })),
    },
  ];

  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escHtml(pg.seoTitle)}</title>
<meta name="description" content="${escHtml(pg.excerpt)}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:url" content="${url}">
<meta property="og:title" content="${escHtml(pg.seoTitle)}">
<meta property="og:description" content="${escHtml(pg.excerpt)}">
<meta property="og:image" content="${ogImg}">
<meta property="og:locale" content="he_IL">
<meta property="og:site_name" content="LEDLink">
<meta name="twitter:card" content="summary_large_image">
${SITE_FONTS}
${SITE_TRACKING}
${schemas.map(o => `<script type="application/ld+json">${ld(o)}</script>`).join('\n')}
<style>${SITE_CSS}${GUIDE_CSS}${PROFILE_CSS}</style>
</head>
<body>
${SITE_HEADER}
<main>
  <nav class="crumbs" aria-label="פירורי לחם">
    ${crumbs.map(([n, item], i) => i < crumbs.length - 1 ? `<a href="${item.replace(BASE_URL, '')}">${escHtml(n)}</a><span>›</span>` : escHtml(n)).join('')}
  </nav>
  <article>
    <div class="cat">פרופילי אלומיניום · ייצור LEDLink רחובות</div>
    <h1>${escHtml(pg.title)}</h1>
    <p class="lead">${escHtml(pg.excerpt)}</p>
    ${pg.body.map(guideBlock).join('\n    ')}
  </article>

  <h2>${pg.slug ? 'הדגמים' : 'כל הדגמים'} — מידות ומפרט</h2>
  <div class="tbl"><table class="models">
    <thead><tr><th scope="col">דגם</th><th scope="col">סוג</th><th scope="col">רוחב × גובה</th><th scope="col">הספק סטריפ</th><th scope="col">לומן</th><th scope="col"></th></tr></thead>
    <tbody>
${profileRows(ids)}
    </tbody>
  </table></div>
  <p style="font-size:13px;color:#777">המידות, ההספק והלומן לפי דפי הנתונים של LEDLink. כל הדגמים נחתכים עד 6 מטר ומגיעים בשחור, בלבן או בגוון RAL.</p>

  <h2>שאלות נפוצות</h2>
  <div class="faq" style="max-width:760px">
    ${pg.faq.map(([q, a]) => `<details><summary>${escHtml(q)}</summary><p>${escHtml(a)}</p></details>`).join('\n    ')}
  </div>

  <div class="cta" style="max-width:760px">
    <p>צריכים הצעת מחיר או עזרה בבחירת הדגם?</p>
    <div class="actions">
      <a class="btn btn-wa" href="https://wa.me/${WA_NUMBER}?text=${encodeURIComponent(waText)}" target="_blank" rel="noopener">שליחת הודעה בוואטסאפ</a>
      <a class="btn btn-cat" href="/catalog.html?tab=${encodeURIComponent('פרופילים')}">לקטלוג הפרופילים</a>
    </div>
  </div>

  <h2>עוד על פרופילים</h2>
  <div class="more">${others.map(o => `<a href="${profilePageUrl(o).replace(BASE_URL, '')}"><small>פרופילים</small>${escHtml(o.title)}</a>`).join('')}<a href="/guides/led-profile-by-room/"><small>מדריך</small>איזה פרופיל LED מתאים לאיזה חלל?</a><a href="/guides/kitchen-led-profile/"><small>מדריך</small>איך לבחור פרופיל LED למטבח?</a></div>
</main>
${SITE_FOOTER}
</body>
</html>`;
}

for (const pg of PROFILE_PAGES) {
  const dir = join(DIST, 'profiles', pg.slug);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'index.html'), buildProfilePage(pg), 'utf8');
}
console.log(`generate-static: profile pages  →  dist/profiles/  (${PROFILE_PAGES.length} pages)`);

// ── 7b3. Kitchen landing page (dist/kitchen-led-lighting/index.html) ────────
// Landing page for private customers searching "פס לד למטבח" and the like,
// and the target of the kitchen ad group. Every WhatsApp link reports
// whatsapp_click through SITE_TRACKING; data-track tells the buttons apart.
const KITCHEN_URL = `${BASE_URL}/kitchen-led-lighting/`;
const KITCHEN_CSS = `
  .k-hero{display:grid;grid-template-columns:1.1fr 1fr;gap:32px;align-items:center;margin-bottom:8px}
  .k-hero img{width:100%;height:auto;border-radius:12px;display:block}
  .k-hero p.sub{font-size:18px;color:#444;margin:0 0 20px}
  .k-zones{display:grid;grid-template-columns:repeat(3,1fr);gap:16px}
  .k-zone{background:#fff;border:1px solid #E0DDD6;border-radius:12px;padding:20px;display:flex;flex-direction:column;gap:10px}
  .k-zone h3{margin:0;font-size:18px;font-weight:800}
  .k-zone p{margin:0;font-size:15px;color:#444}
  .k-zone .k-prods{display:flex;gap:8px;flex-wrap:wrap;margin-top:auto;padding-top:8px}
  .k-zone .k-prods a{display:flex;align-items:center;gap:8px;background:#FAFAF7;border:1px solid #EEEBE4;border-radius:8px;padding:6px 10px;text-decoration:none;font-size:13px;font-weight:600}
  .k-zone .k-prods a:hover{border-color:#E8A020}
  .k-zone .k-prods img{width:36px;height:36px;object-fit:contain}
  .k-steps{display:grid;grid-template-columns:repeat(3,1fr);gap:16px;counter-reset:s}
  .k-steps div{background:#fff;border:1px solid #E0DDD6;border-radius:12px;padding:18px 20px;font-size:15px}
  .k-steps div::before{counter-increment:s;content:counter(s);display:inline-flex;width:28px;height:28px;border-radius:50%;background:#E8A020;color:#1C1C1C;font-weight:800;align-items:center;justify-content:center;margin-bottom:8px}
  .k-steps b{display:block;font-size:16px}
  .k-note{margin:14px 0 0;font-size:15px;color:#444}
  .k-faq{max-width:800px;display:flex;flex-direction:column;gap:10px}
  .k-faq details{background:#fff;border:1px solid #E0DDD6;border-radius:10px;padding:14px 18px}
  .k-faq summary{font-weight:700;cursor:pointer}
  .k-faq p{margin:10px 0 0;color:#444}
  .k-faq a{color:#C4880A;font-weight:600}
  .k-proof{display:grid;grid-template-columns:1fr 1fr;gap:24px;align-items:center}
  .k-proof img{width:100%;height:auto;border-radius:12px;display:block}
  .k-quote{background:#fff;border:1px solid #E0DDD6;border-radius:12px;padding:20px 24px}
  .k-quote .stars{color:#E8A020;font-size:18px;letter-spacing:2px}
  .k-quote blockquote{margin:8px 0;font-size:17px}
  .k-quote small{color:#777}
  .k-form{background:#1A1A1A;color:#fff;border-radius:12px;padding:24px;max-width:800px}
  .k-form h2{margin:0 0 6px;color:#fff}
  .k-form p{margin:0 0 16px;color:#CCC}
  .k-fields{display:grid;grid-template-columns:repeat(3,1fr);gap:12px;margin-bottom:16px}
  .k-fields label{display:flex;flex-direction:column;gap:6px;font-size:14px;color:#DDD}
  .k-fields input,.k-fields select{font:inherit;padding:10px 12px;border-radius:8px;border:1px solid #444;background:#2A2A2A;color:#fff}
  @media (max-width:760px){
    .k-hero,.k-proof{grid-template-columns:1fr}
    .k-zones,.k-steps,.k-fields{grid-template-columns:1fr}
  }
`;

function buildKitchenPage() {
  const prod = id => {
    const p = products.find(x => x.id === id);
    if (!p) { console.warn(`generate-static: WARNING — kitchen page product ${id} not found`); return ''; }
    return `<a href="/product/${p.id}/"><img src="/${p.img}" alt="" width="36" height="36" loading="lazy">${escHtml(displayName(p))}</a>`;
  };
  const wa = (text, track) =>
    `href="https://wa.me/${WA_NUMBER}?text=${encodeURIComponent(text)}" target="_blank" rel="noopener" data-track="${track}"`;
  const title = 'תאורת לד למטבח — פרופילים וסטריפ לד מתחת לארונות ומעל האי';
  const desc  = 'פרופילי אלומיניום וסטריפ לד למטבח: מתחת לארונות, מעל אי המטבח ושקוע בגבס. ייעוץ בחינם בוואטסאפ, ישירות מהיצרן ברחובות.';
  const faq = [
    ['איזה צבע אור מתאים למטבח?',
     `3000K (לבן חם) נותן אווירה נעימה, ו-4000K (לבן ניטרלי) נוח יותר לעבודה על השיש. להשוואה מלאה: <a href="/guides/color-temperature-guide/">מדריך טמפרטורת צבע</a>.`],
    ['צריך פרופיל מוגן מים מעל השיש?',
     `ליד הכיור והכיריים יש אדים והתזות, ולכן מומלץ IP54 ומעלה. בתקרה מספיק IP20. הסבר על הדירוגים: <a href="/guides/ip-rating-guide/">מדריך IP</a>.`],
    ['אפשר להדליק את התאורה במגע או בחיישן?',
     'כן. אפשר להוסיף חיישן תנועה או מתג נפרד לתאורת השיש, כך שתדליקו אותה בלי לגעת בתאורה הכללית.'],
    ['כמה סטריפ וכמה ספק כוח צריך?',
     `שלחו לנו את אורך הארונות ונרכיב לכם רשימה מלאה. אם תרצו לחשב לבד: <a href="/tools.html">כלי התכנון</a>.`],
  ];
  const faqSchema = {
    '@context': 'https://schema.org', '@type': 'FAQPage',
    mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q,
      acceptedAnswer: { '@type': 'Answer', text: a.replace(/<[^>]+>/g, '') } })),
  };
  const breadcrumbSchema = {
    '@context': 'https://schema.org', '@type': 'BreadcrumbList',
    itemListElement: [['דף הבית', `${BASE_URL}/`], ['תאורת לד למטבח', KITCHEN_URL]]
      .map(([n, item], i) => ({ '@type': 'ListItem', position: i + 1, name: n, item })),
  };
  const hero = 'projects/led-ceiling-strip-restaurant-parallel.jpg';   // kitchen: under-cabinet strip + island pendant
  const proof = 'projects/led-office-towers-cornice-night.jpg';        // kitchen: recessed drywall lines

  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${escHtml(title)} | LEDLink</title>
<meta name="description" content="${escHtml(desc)}">
<link rel="canonical" href="${KITCHEN_URL}">
<meta property="og:type" content="website">
<meta property="og:url" content="${KITCHEN_URL}">
<meta property="og:title" content="${escHtml(title)}">
<meta property="og:description" content="${escHtml(desc)}">
<meta property="og:image" content="${BASE_URL}/${hero}">
<meta property="og:locale" content="he_IL">
<meta property="og:site_name" content="LEDLink">
${SITE_FONTS}
${SITE_TRACKING}
<script type="application/ld+json">${ld(faqSchema)}</script>
<script type="application/ld+json">${ld(breadcrumbSchema)}</script>
<style>${SITE_CSS}${KITCHEN_CSS}</style>
</head>
<body>
${SITE_HEADER}
<main>
  <nav class="crumbs" aria-label="פירורי לחם"><a href="/">דף הבית</a><span>›</span>תאורת לד למטבח</nav>

  <section class="k-hero">
    <div>
      <div class="cat">ללקוחות פרטיים · ישירות מהיצרן</div>
      <h1>תאורת לד למטבח — מתחת לארונות, מעל האי ובתוך הגבס</h1>
      <p class="sub">פרופילי אלומיניום וסטריפ לד שנותנים קו אור נקי על השיש. ספרו לנו על המטבח, ונמליץ בדיוק מה להזמין — ייעוץ בחינם בוואטסאפ.</p>
      <div class="actions">
        <a class="btn btn-wa" ${wa('שלום LEDLink, אני מתכנן/ת תאורת לד למטבח ואשמח לייעוץ.', 'kitchen_hero')}>שלחו לנו את מידות המטבח בוואטסאפ</a>
        <a class="btn btn-cat" href="#zones">איזה פרופיל מתאים?</a>
      </div>
    </div>
    <img src="/${hero}" alt="מטבח עם תאורת לד מתחת לארונות וגוף תלוי מעל האי" width="800" height="600" fetchpriority="high">
  </section>

  <h2 id="zones">שלושה מקומות לתאורת לד במטבח</h2>
  <div class="k-zones">
    <div class="k-zone">
      <h3>מתחת לארונות העליונים</h3>
      <p>פרופיל דק שנצמד לתחתית הארון, עם מפזר חלבי. האור יורד ישר על השיש — בלי סנוור ובלי נקודות אור.</p>
      <div class="k-prods">${prod('ledlink-1707')}${prod('ledlink-1013')}${prod('ledlink-1616')}</div>
    </div>
    <div class="k-zone">
      <h3>מעל אי המטבח</h3>
      <p>פרופיל תלוי שנראה כמו קו אור צף. ההמלצה: אורך של 70%–80% מאורך האי, בגובה 70–85 ס״מ מעל המשטח.</p>
      <div class="k-prods">${prod('ledlink-tuba60')}</div>
    </div>
    <div class="k-zone">
      <h3>שקוע בגבס או בארון</h3>
      <p>רק פס אור נקי, בלי פרופיל גלוי. מתכננים אותו לפני עבודות הגבס — כדאי לדבר איתנו כבר בשלב התכנון.</p>
      <div class="k-prods">${prod('ledlink-5213')}</div>
    </div>
  </div>

  <h2>מה צריך לקנות?</h2>
  <div class="k-steps">
    <div><b>פרופיל עם מפזר</b>מגן על הסטריפ ומפזר את האור לקו אחיד.</div>
    <div><b>סטריפ לד</b>סטריפ COB נותן קו אור רציף, בלי נקודות שנראות דרך המפזר.</div>
    <div><b>ספק כוח</b>לפי האורך וההספק של הסטריפ.</div>
  </div>
  <p class="k-note">אין צורך לחשב לבד — שלחו אורך וצבע אור, ואנחנו נרכיב לכם רשימה מלאה.</p>

  <h2>שאלות שכולם שואלים</h2>
  <div class="k-faq">${faq.map(([q, a]) => `<details><summary>${escHtml(q)}</summary><p>${a}</p></details>`).join('')}</div>

  <h2>לקוחות מספרים</h2>
  <div class="k-proof">
    <div class="k-quote">
      <div class="stars" aria-label="5 כוכבים">★★★★★</div>
      <blockquote>״קניתי לדים בפרופיל אלומיניום פלוס ספק כוח, השירות המחיר ואיכות המוצר מצויינים, מומלץ בחום!!!״</blockquote>
      <small>איתן · ביקורת בגוגל · דירוג 5.0 בגוגל</small>
      <p class="k-note">אפשר גם לבוא לראות ולאסוף: יצירה 19, רחובות.</p>
    </div>
    <img src="/${proof}" alt="מטבח עם פרופילי לד שקועים בתקרת הגבס" width="1200" height="863" loading="lazy">
  </div>

  <form id="lead" class="k-form" style="margin-top:48px" onsubmit="return false">
    <h2>קבלו רשימת קנייה למטבח שלכם</h2>
    <p>ממלאים שלושה פרטים, וההודעה נפתחת בוואטסאפ מוכנה לשליחה.</p>
    <div class="k-fields">
      <label>אורך הארונות (מטר)<input id="k-len" type="number" min="0.5" step="0.1" inputmode="decimal" placeholder="3.2"></label>
      <label>איפה התאורה<select id="k-zone"><option>מתחת לארונות</option><option>מעל האי</option><option>שקוע בגבס</option><option>עוד לא יודע/ת</option></select></label>
      <label>צבע אור<select id="k-cct"><option>3000K לבן חם</option><option>4000K לבן ניטרלי</option><option>עוד לא יודע/ת</option></select></label>
    </div>
    <a id="k-send" class="btn btn-wa" ${wa('שלום LEDLink, אני מתכנן/ת תאורת לד למטבח ואשמח לרשימת קנייה.', 'kitchen_form')}>שליחה בוואטסאפ</a>
  </form>
</main>
${SITE_FOOTER}
<script>(function(){var a=document.getElementById('k-send');function u(){var l=document.getElementById('k-len').value,z=document.getElementById('k-zone').value,c=document.getElementById('k-cct').value;var t='שלום LEDLink, אני מתכנן/ת תאורת לד למטבח ואשמח לרשימת קנייה.\\nאורך: '+(l?l+' מטר':'לא ידוע')+'\\nמיקום: '+z+'\\nצבע אור: '+c;a.href='https://wa.me/${WA_NUMBER}?text='+encodeURIComponent(t);}['k-len','k-zone','k-cct'].forEach(function(i){var e=document.getElementById(i);e.addEventListener('input',u);e.addEventListener('change',u);});u();})();</script>
</body>
</html>`;
}

mkdirSync(join(DIST, 'kitchen-led-lighting'), { recursive: true });
writeFileSync(join(DIST, 'kitchen-led-lighting', 'index.html'), buildKitchenPage(), 'utf8');
console.log('generate-static: kitchen landing  →  dist/kitchen-led-lighting/');

// ── 7c. tools.html static content ───────────────────────────────────────────
// The calculators are a React app: without JS the page is empty. Inject what
// each calculator does and how it computes (src/tools/toolInfo.js — the same
// text the app shows under each tool), plus an ItemList of WebApplication.
{
  const p = join(DIST, 'tools.html');
  let html = readFileSync(p, 'utf8');
  const tools = Object.entries(TOOL_INFO);
  const toolUrl = id => `${BASE_URL}/tools.html?tool=${id}`;

  const list = `<noscript><div style="font-family:sans-serif;direction:rtl;padding:16px;max-width:800px;margin:0 auto">` +
    `<h1>כלי תכנון הנדסיים לתאורת LED</h1>` +
    `<p>מחשבונים חינמיים של LEDLink לאנשי מקצוע ובעלי בתים. התוצאות הן הערכה ראשונית ואינן תחליף לתכנון הנדסי.</p>` +
    tools.map(([id, t]) =>
      `<section><h2><a href="/tools.html?tool=${id}">${escHtml(t.title)}</a></h2>` +
      `<p>${escHtml(t.summary)}</p><p>${escHtml(t.how)}</p>` +
      (t.example ? `<p>דוגמה: ${escHtml(t.example)}</p>` : '') + `</section>`).join('') +
    `</div></noscript>`;

  const schema = {
    '@context': 'https://schema.org',
    '@type': 'ItemList',
    name: 'כלי תכנון לתאורת LED — LEDLink',
    itemListElement: tools.map(([id, t], i) => ({
      '@type': 'ListItem',
      position: i + 1,
      item: {
        '@type': 'WebApplication',
        name: t.title,
        description: t.summary,
        url: toolUrl(id),
        applicationCategory: 'UtilitiesApplication',
        operatingSystem: 'Any',
        inLanguage: 'he',
        isAccessibleForFree: true,
        provider: { '@type': 'Organization', name: 'LEDLink', url: `${BASE_URL}/` }
      }
    }))
  };

  const before = html;
  html = html.replace(/<div id="root">\s*<\/div>/, `<div id="root">${list}</div>`);
  if (html === before) console.warn('generate-static: WARNING — #root not found in dist/tools.html');
  html = html.replace('</head>', `<script type="application/ld+json">${ld(schema)}</script>\n</head>`);
  writeFileSync(p, html, 'utf8');
  console.log(`generate-static: tool descriptions (${tools.length})  →  dist/tools.html`);
}


// ── 8. Share pages (dist/share/{id}.html) ───────────────────────────────────

const shareDir = join(DIST, 'share');
mkdirSync(shareDir, { recursive: true });

function buildSharePage(p) {
  const name    = escHtml(cleanName(p.name));
  const rawDesc = p.desc ? cleanName(p.desc.split('|')[0].trim()) : '';
  const desc    = escHtml(rawDesc);
  const imgUrl  = p.img
    ? (p.img.startsWith('http') ? p.img : `${BASE_URL}/${p.img}`)
    : `${BASE_URL}/hero.webp`;
  const pageUrl = `${BASE_URL}/share/${p.id}.html`;
  const target  = `${BASE_URL}/catalog.html?product=${encodeURIComponent(p.id)}`;

  return `<!DOCTYPE html>
<html lang="he" dir="rtl">
<head>
<meta charset="UTF-8">
<meta http-equiv="refresh" content="0;url=${target}">
<link rel="canonical" href="${target}">
<title>${name} — LEDLink</title>
<meta name="robots" content="noindex">

<!-- Open Graph -->
<meta property="og:type" content="product">
<meta property="og:url" content="${pageUrl}">
<meta property="og:title" content="${name} — LEDLink">
<meta property="og:description" content="${desc || 'רכיב LED מקצועי — LEDLink'}">
<meta property="og:image" content="${imgUrl}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:locale" content="he_IL">
<meta property="og:site_name" content="LEDLink">

<!-- Twitter / WhatsApp fallback -->
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${name} — LEDLink">
<meta name="twitter:description" content="${desc || 'רכיב LED מקצועי — LEDLink'}">
<meta name="twitter:image" content="${imgUrl}">
</head>
<body>
<p style="font-family:sans-serif;direction:rtl;padding:16px">
  מועבר לדף המוצר… <a href="${target}">${name}</a>
</p>
</body>
</html>`;
}

for (const p of products) {
  writeFileSync(join(shareDir, `${p.id}.html`), buildSharePage(p), 'utf8');
}
console.log(`generate-static: share pages  →  dist/share/  (${products.length} files)`);

// ── 9. robots.txt ────────────────────────────────────────────────────────────

const robotsTxt = `\
User-agent: *
Allow: /

# Block query parameters that generate duplicate content.
# ?tab= and ?tool= are allowed (meaningful navigation, canonical tag handles dedup).
Disallow: /*?q=
Disallow: /*?filter=
Disallow: /*?search=
Disallow: /*?ip=
Disallow: /*?voltage=
Disallow: /*?power=
Disallow: /*?color=
Disallow: /*?type=
Disallow: /*?lmw=
Disallow: /*?dimming=
Disallow: /*?output=
Disallow: /*?%D7%A2%D7%9E%D7%A2%D7%95%D7%9D=
Disallow: /*?%D7%94%D7%A1%D7%A4%D7%A7=
Disallow: /*?עמעום=
Disallow: /*?הספק=

Sitemap: ${BASE_URL}/sitemap.xml
`;
writeFileSync(join(DIST, 'robots.txt'), robotsTxt, 'utf8');
console.log('generate-static: robots.txt  →  dist/robots.txt');
