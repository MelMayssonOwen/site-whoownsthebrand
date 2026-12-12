// Pulls newly published TimeToPost AutoSEO posts into this static site.
// Each new post becomes /<slug>/index.html, rendered inside an existing page's
// layout, and is appended to sitemap.xml. The Pages artifact can also refresh
// one allowlisted page in place.
import fs from 'node:fs';
import path from 'node:path';

const ARTIFACT_MODE = process.env.TTP_PAGES_ARTIFACT === '1';
const REFRESH_SLUG = 'how-to-find-out-who-owns-a-brand-2026';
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

function isPastPublication(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}(?:$|T)/.test(value)) return false;
  if (!(Date.parse(value) < Date.now())) return false;
  // Date.parse can roll an invalid calendar day into the following month.
  const day = value.slice(0, 10);
  return new Date(day).toISOString().slice(0, 10) === day;
}

function canRefresh(post, slug) {
  return post?.slug === slug && isPastPublication(post.publishedAt) &&
    (post.status == null || ['publish', 'published'].includes(post.status)) &&
    typeof post.title === 'string' && scrub(post.title).trim() &&
    typeof post.bodyHtml === 'string' && scrub(post.bodyHtml).trim() &&
    [post.excerpt, post.coverImageUrl, post.coverImageAlt].every(value => value == null || typeof value === 'string');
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

function updateSitemap(slug, date, refresh) {
  const f = path.join(ROOT, 'sitemap.xml');
  if (!fs.existsSync(f)) return;
  const loc = `<loc>${SITE}/${slug}/</loc>`;
  let x = fs.readFileSync(f, 'utf8');
  if (x.includes(loc)) {
    if (!refresh) return;
    x = x.replace(/<url>[\s\S]*?<\/url>/g, entry =>
      entry.includes(loc) ? entry.replace(/<lastmod>[^<]*<\/lastmod>/, `<lastmod>${date}</lastmod>`) : entry);
  } else {
    x = x.replace(/<\/urlset>/, `<url>${loc}<lastmod>${date}</lastmod><changefreq>monthly</changefreq></url>\n</urlset>`);
  }
  fs.writeFileSync(f, x);
}

const tpl = pickTemplate();
const SITE_NAME = process.env.SITE_NAME || (tpl.match(/property="og:site_name"\s+content="([^"]+)"/i) || [])[1] || domain;
const added = [];
let refreshed = false;
for (let offset = 0; ; offset += 50) {
  const list = await get(`${API}/api/autoseo/public/${TOKEN}/posts?limit=50&offset=${offset}`);
  if (ARTIFACT_MODE && !Array.isArray(list?.posts)) throw new Error('Published feed response is missing a posts array');
  const posts = list.posts || [];
  for (const s of posts) {
    const slug = String(s.slug || '').toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,150}$/.test(slug)) continue;
    const dir = path.join(ROOT, slug);
    const exists = fs.existsSync(dir);
    const refresh = ARTIFACT_MODE && exists && s.slug === REFRESH_SLUG && !refreshed;
    if (exists && !refresh) continue;
    const detailUrl = `${API}/api/autoseo/public/${TOKEN}/posts/${encodeURIComponent(slug)}`;
    const detail = refresh ? await get(detailUrl).catch(() => null) : await get(detailUrl);
    const { post } = ARTIFACT_MODE ? (detail ?? {}) : detail;
    if (refresh && !canRefresh(post, slug)) continue;
    if (ARTIFACT_MODE && (typeof post?.bodyHtml !== 'string' || !post.bodyHtml.trim())) {
      throw new Error('Published post response is missing bodyHtml');
    }
    if (!post?.bodyHtml) continue;
    let html;
    try {
      html = render(tpl, { ...post, slug });
    } catch (error) {
      if (refresh) continue;
      throw error;
    }
    if (!exists) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'index.html'), html);
    updateSitemap(slug, (post.publishedAt ? new Date(post.publishedAt) : new Date()).toISOString().slice(0, 10), refresh);
    if (refresh) refreshed = true;
    else added.push(slug);
  }
  if (posts.length < 50) break;
}
if (ARTIFACT_MODE) console.log(`Rendered ${added.length} new posts${refreshed ? ' and refreshed the canonical page' : ''}.`);
else console.log(added.length ? `Added: ${added.join(', ')}` : 'No new posts.');
