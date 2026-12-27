// Pulls newly published TimeToPost AutoSEO posts into this static site.
// Each new post becomes /<slug>/index.html, rendered inside an existing page's
// layout, and is appended to sitemap.xml. Static pages always win.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ARTIFACT_MODE = process.env.TTP_PAGES_ARTIFACT === '1';
const TOKEN = process.env.TTP_PUBLIC_TOKEN;
if (ARTIFACT_MODE && !TOKEN?.trim()) throw new Error('TTP_PUBLIC_TOKEN is required to build the Pages artifact');
if (!TOKEN) { console.log('TTP_PUBLIC_TOKEN not set; nothing to do.'); process.exit(0); }
const API = (process.env.TTP_API || 'https://api.timetopost.co').replace(/\/$/, '');
const ROOT = process.cwd();
const domain = fs.readFileSync(path.join(ROOT, 'CNAME'), 'utf8').trim();
const SITE = `https://${domain}`;

const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// The token must never reach the public site: rewrite TTP hosted URLs to ours.
const hostedPrefix = new RegExp(`https?://(?:www\\.)?timetopost\\.co/hosted/${TOKEN.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/?`, 'g');
const scrub = s => String(s ?? '').replace(hostedPrefix, `${SITE}/`).split(TOKEN).join('');

function pickTemplate() {
  if (process.env.TEMPLATE) return fs.readFileSync(path.join(ROOT, process.env.TEMPLATE), 'utf8');
  // Prefer an existing article page (og:type article) as the layout.
  const ok = [];
  for (const d of fs.readdirSync(ROOT).sort()) {
    const f = path.join(ROOT, d, 'index.html');
    if (!d.startsWith('.') && fs.existsSync(f)) {
      const h = fs.readFileSync(f, 'utf8');
      if (/<main[\s>]/i.test(h) && /<\/main>/i.test(h) && /<title>/i.test(h)) ok.push(h);
    }
  }
  const pick = ok.find(h => /og:type"\s+content="article"/i.test(h)) || ok[0];
  if (!pick) throw new Error('No template page with <main> found');
  return pick;
}

async function get(url) {
  const r = await fetch(url, {
    headers: { accept: 'application/json' },
    redirect: ARTIFACT_MODE ? 'error' : 'follow',
  }).catch(() => { throw new Error('Published feed request failed'); });
  if (!r.ok) throw new Error(`Published feed request failed with HTTP ${r.status}`);
  return r.json().catch(() => { throw new Error('Published feed response is not valid JSON'); });
}

// Pin the deployed guide in the source tree. Refuse an altered or missing
// copy before generating a Pages artifact, even if the feed still lists it.
const pinnedSlug = 'how-to-find-out-who-owns-a-brand-2026';
const pinnedHash = 'a89746a6d20298b539bb08b5eb054bf917f293d908d38644e013c803f4e572be';
const pinnedFile = path.join(ROOT, pinnedSlug, 'index.html');
if (!fs.existsSync(pinnedFile) || createHash('sha256').update(fs.readFileSync(pinnedFile)).digest('hex') !== pinnedHash) {
  throw new Error(`Pinned guide is missing or changed: ${pinnedSlug}`);
}

function render(tpl, post) {
  const url = `${SITE}/${post.slug}/`;
  const title = scrub(post.title), desc = scrub(post.excerpt || '');
  const body = scrub(post.bodyHtml || '');
  const date = post.publishedAt ? new Date(post.publishedAt) : new Date();
  const ld = {
    '@context': 'https://schema.org', '@type': 'Article', headline: title, description: desc,
    datePublished: date.toISOString(), dateModified: date.toISOString(), mainEntityOfPage: url,
    author: { '@type': 'Organization', name: SITE_NAME, url: `${SITE}/` },
    publisher: { '@type': 'Organization', name: SITE_NAME, url: `${SITE}/` },
    ...(post.coverImageUrl ? { image: scrub(post.coverImageUrl) } : {}),
  };
  const crumb = { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE}/` },
    { '@type': 'ListItem', position: 2, name: title, item: url } ] };
  const jsonLd = s => `<script type="application/ld+json">${JSON.stringify(s).replace(/</g, '\\u003c')}</script>`;
  const h1 = /^\s*<h1[\s>]/i.test(body) ? '' : `<h1>${esc(title)}</h1>\n`;
  const cover = post.coverImageUrl ? `<p><img src="${esc(scrub(post.coverImageUrl))}" alt="${esc(post.coverImageAlt || '')}" loading="lazy" style="max-width:100%;height:auto"></p>\n` : '';
  // Keep the template's own <main ...> tag so the site's CSS applies.
  const mainOpen = (tpl.match(/<main(?:\s[^>]*)?>/i) || ['<main>'])[0];
  const hasWrap = /class="[^"]*\bwrap\b/i.test(mainOpen);
  const inner = `<div class="crumb"><a href="/">Home</a> / ${esc(title)}</div>\n<article>\n${h1}<p class="updated">Published ${date.toISOString().slice(0, 10)}</p>\n${cover}${body}\n</article>`;
  const main = `${mainOpen}\n${hasWrap ? inner : `<div class="wrap">\n${inner}\n</div>`}\n</main>`;
  let h = tpl;
  const replaceAttribute = (pattern, value) => {
    h = h.replace(pattern, (_, open, close) => `${open}${value}${close}`);
  };
  h = h.replace(/<script type="application\/ld\+json">[\s\S]*?<\/script>\s*/gi, '');
  h = h.replace(/<title>[\s\S]*?<\/title>/i, () => `<title>${esc(title)}</title>`);
  replaceAttribute(/(<meta\s+name="description"\s+content=")[^"]*(")/i, esc(desc));
  replaceAttribute(/(<link\s+rel="canonical"\s+href=")[^"]*(")/i, url);
  replaceAttribute(/(<meta\s+property="og:title"\s+content=")[^"]*(")/i, esc(title));
  replaceAttribute(/(<meta\s+property="og:description"\s+content=")[^"]*(")/i, esc(desc));
  replaceAttribute(/(<meta\s+property="og:url"\s+content=")[^"]*(")/i, url);
  replaceAttribute(/(<meta\s+name="twitter:title"\s+content=")[^"]*(")/i, esc(title));
  replaceAttribute(/(<meta\s+name="twitter:description"\s+content=")[^"]*(")/i, esc(desc));
  if (!/rel="canonical"/i.test(h)) h = h.replace(/<\/head>/i, () => `<link rel="canonical" href="${url}">\n</head>`);
  h = h.replace(/<\/head>/i, () => `${jsonLd(crumb)}\n${jsonLd(ld)}\n</head>`);
  h = h.replace(/<main[\s>][\s\S]*<\/main>/i, () => main);
  if (h.includes(TOKEN)) throw new Error('token leaked into rendered page');
  return h;
}

function updateSitemap(slug, date) {
  const f = path.join(ROOT, 'sitemap.xml');
  if (!fs.existsSync(f)) return;
  const loc = `<loc>${SITE}/${slug}/</loc>`;
  const x = fs.readFileSync(f, 'utf8');
  if (x.includes(loc)) return;
  fs.writeFileSync(f, x.replace(/<\/urlset>/, `<url>${loc}<lastmod>${date}</lastmod><changefreq>monthly</changefreq></url>\n</urlset>`));
}

const tpl = pickTemplate();
const SITE_NAME = process.env.SITE_NAME || (tpl.match(/property="og:site_name"\s+content="([^"]+)"/i) || [])[1] || domain;
const added = [];
const published = new Set();
for (let offset = 0; ; offset += 50) {
  const list = await get(`${API}/api/autoseo/public/${TOKEN}/posts?limit=50&offset=${offset}`);
  if (ARTIFACT_MODE && !Array.isArray(list?.posts)) throw new Error('Published feed response is missing a posts array');
  const posts = list.posts || [];
  for (const s of posts) {
    const slug = String(s.slug || '').toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,150}$/.test(slug)) continue;
    published.add(slug);
    const dir = path.join(ROOT, slug);
    if (fs.existsSync(dir)) continue;
    const detailUrl = `${API}/api/autoseo/public/${TOKEN}/posts/${encodeURIComponent(slug)}`;
    const detail = await get(detailUrl);
    const { post } = ARTIFACT_MODE ? (detail ?? {}) : detail;
    if (ARTIFACT_MODE && (typeof post?.bodyHtml !== 'string' || !post.bodyHtml.trim())) {
      throw new Error('Published post response is missing bodyHtml');
    }
    if (!post?.bodyHtml) continue;
    const html = render(tpl, { ...post, slug });
    fs.mkdirSync(dir);
    fs.writeFileSync(path.join(dir, 'index.html'), html, { flag: 'wx' });
    updateSitemap(slug, (post.publishedAt ? new Date(post.publishedAt) : new Date()).toISOString().slice(0, 10));
    added.push(slug);
  }
  if (posts.length < 50) break;
}
if (ARTIFACT_MODE) console.log(`Rendered ${added.length} new posts.`);
else console.log(added.length ? `Added: ${added.join(', ')}` : 'No new posts.');

// Add navigation only to the disposable Pages homepage. Use the actual
// rendered titles and dates, including articles already in the repository.
function linkPublishedArticles() {
  const file = path.join(ROOT, 'index.html');
  if (!fs.existsSync(file)) return;
  const home = fs.readFileSync(file, 'utf8');
  if (home.includes('id="published-guides"')) return;
  const items = [];
  for (const slug of published) {
    const page = path.join(ROOT, slug, 'index.html');
    if (!fs.existsSync(page) || home.includes(`href="/${slug}/"`)) continue;
    const html = fs.readFileSync(page, 'utf8');
    const date = html.match(/<p class="updated">Published (\d{4}-\d{2}-\d{2})/i)?.[1];
    // Title text is already entity-escaped. Never copy markup into a link.
    const title = html.match(/<title>([^<>]+)<\/title>/i)?.[1].trim();
    if (!date || !title || /<meta[^>]+noindex/i.test(html)) continue;
    items.push({ date, slug, link: `<li><a href="/${slug}/">${title}</a></li>` });
  }
  if (!items.length) return;
  items.sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
  const list = rows => `<ul>\n${rows.map(row => row.link).join('\n')}\n</ul>`;
  const older = items.length > 4
    ? `<details><summary>More articles (${items.length - 4})</summary>${list(items.slice(4))}</details>`
    : '';
  const wrap = /<main[^>]*class="[^"]*\bwrap\b/i.test(home) ? '' : ' class="wrap"';
  const section = `<section id="published-guides"${wrap}><h2>More from the archive</h2>\n${list(items.slice(0, 4))}\n${older}</section>\n`;
  fs.writeFileSync(file, home.replace(/<\/main>/i, () => section + '</main>'));
}

if (ARTIFACT_MODE) linkPublishedArticles();
