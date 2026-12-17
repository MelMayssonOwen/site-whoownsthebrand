import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const slug = 'how-to-find-out-who-owns-a-brand-2026';
const existingSlug = 'existing-fixture';
const newSlug = 'new-fixture';
const site = 'https://whoownsthebrand.com';
const token = 'fixture-public-token';
const api = 'https://feed.example';
const canonical = `${site}/${newSlug}/`;
const pinnedUrl = `${site}/${slug}/`;
const pull = new URL('./pull.mjs', import.meta.url).href;
const pinnedPage = fs.readFileSync(new URL(`../../${slug}/index.html`, import.meta.url));
const existingPage = Buffer.from('<title>Fixture</title>\r\n<main>Fixture π</main>\r\n');
const otherEntry = `<url><loc>${site}/${existingSlug}/</loc><lastmod>2020-01-01</lastmod></url>`;
const sitemap = `<urlset>\n<url><loc>${pinnedUrl}</loc><lastmod>2026-12-12</lastmod></url>\n${otherEntry}\n</urlset>\n`;
const post = {
  slug: newSlug,
  title: 'Fixture $10 & $&',
  excerpt: 'Fixture $20',
  bodyHtml: `<p><a href="https://timetopost.co/hosted/${token}/${newSlug}/">Fixture link</a></p>`,
  publishedAt: '2021-02-03T04:05:06.000Z',
};

function runPull(t, {
  artifact = '1',
  guide = pinnedPage,
  posts = [{ slug, url: 'https://unused.example/' }, { slug: existingSlug }],
  details = {},
  feed = { json: { posts } },
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ttp-pull-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'CNAME'), 'whoownsthebrand.com\n');
  fs.writeFileSync(path.join(root, 'sitemap.xml'), sitemap);
  for (const [dir, html] of [[slug, guide], [existingSlug, existingPage]]) {
    if (html === null) continue;
    fs.mkdirSync(path.join(root, dir));
    fs.writeFileSync(path.join(root, dir, 'index.html'), html);
  }

  const base = `${api}/api/autoseo/public/${token}/posts`;
  const responses = { [`${base}?limit=50&offset=0`]: feed };
  for (const [detailSlug, response] of Object.entries(details)) {
    responses[`${base}/${detailSlug}`] = response;
  }
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', `
    const responses = ${JSON.stringify(responses)};
    globalThis.fetch = async (url) => {
      const response = responses[url];
      if (!response) {
        console.error('Unexpected fetch');
        process.exit(90);
      }
      if (response.error) throw new Error(response.error);
      return new Response(response.raw ?? JSON.stringify(response.json), { status: response.status ?? 200 });
    };
    await import(${JSON.stringify(pull)});
  `], {
    cwd: root,
    encoding: 'utf8',
    env: { TTP_PAGES_ARTIFACT: artifact, TTP_API: api, TTP_PUBLIC_TOKEN: token },
  });
  assert.ifError(result.error);
  assert.ok(result.status === 0 || result.status === 1, result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /fixture-public-token/);
  return {
    result,
    page: guide === null ? null : fs.readFileSync(path.join(root, slug, 'index.html')),
    addedPage: fs.existsSync(path.join(root, newSlug, 'index.html'))
      ? fs.readFileSync(path.join(root, newSlug, 'index.html'), 'utf8') : null,
    otherPage: fs.readFileSync(path.join(root, existingSlug, 'index.html')),
    sitemap: fs.readFileSync(path.join(root, 'sitemap.xml'), 'utf8'),
    dirs: fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort(),
  };
}

test('publishes a new article without even requesting the pinned guide or another static article', (t) => {
  const output = runPull(t, {
    posts: [{ slug }, { slug: existingSlug }, { slug: newSlug }],
    details: { [newSlug]: { json: { post } } },
  });
  assert.equal(output.result.status, 0, output.result.stderr);
  assert.deepEqual(output.page, pinnedPage);
  const html = output.addedPage;
  assert.ok(html.includes('<title>Fixture $10 &amp; $&amp;</title>'));
  assert.ok(html.includes('<meta property="og:title" content="Fixture $10 &amp; $&amp;">'));
  assert.ok(html.includes('<meta name="description" content="Fixture $20">'));
  assert.ok(html.includes(`<link rel="canonical" href="${canonical}">`));
  assert.ok(html.includes(`<meta property="og:url" content="${canonical}">`));
  assert.ok(html.includes(`<p><a href="${canonical}">Fixture link</a></p>`));
  assert.doesNotMatch(html, /Company Ownership Lookup Tools|fixture-public-token/);
  const data = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)]
    .map(match => JSON.parse(match[1]));
  const article = data.find(item => item['@type'] === 'Article');
  assert.equal(article.headline, post.title);
  assert.equal(article.mainEntityOfPage, canonical);
  assert.equal(article.datePublished, post.publishedAt);
  assert.equal(data.find(item => item['@type'] === 'BreadcrumbList').itemListElement[1].item, canonical);
  assert.equal(output.sitemap.split(`<loc>${canonical}</loc>`).length - 1, 1);
  assert.ok(output.sitemap.includes(`<loc>${canonical}</loc><lastmod>2021-02-03</lastmod>`));
  assert.ok(output.sitemap.includes(otherEntry));
  assert.ok(output.sitemap.includes(`<loc>${pinnedUrl}</loc><lastmod>2026-12-12</lastmod>`));
  assert.doesNotMatch(output.sitemap, /fixture-public-token/);
  assert.deepEqual(output.otherPage, existingPage);
  assert.deepEqual(output.dirs, [existingSlug, slug, newSlug]);
});

test('keeps the pin across duplicate records, case variants, an omitted listing and manual runs', (t) => {
  for (const options of [
    { posts: [{ slug }, { slug }, { slug: slug.toUpperCase() }] },
    { posts: [] },
    { artifact: '0' },
  ]) {
    const output = runPull(t, options);
    assert.equal(output.result.status, 0, output.result.stderr);
    assert.deepEqual(output.page, pinnedPage);
    assert.deepEqual(output.otherPage, existingPage);
    assert.equal(output.sitemap, sitemap);
  }
});

test('fails before fetching if the pinned page is edited or deleted', (t) => {
  for (const guide of [Buffer.concat([pinnedPage, Buffer.from(' ')]), null]) {
    const output = runPull(t, { guide, feed: { error: 'Unexpected request' } });
    assert.equal(output.result.status, 1);
    assert.match(output.result.stderr, /Pinned guide is missing or changed/);
    assert.deepEqual(output.page, guide);
    assert.equal(output.sitemap, sitemap);
  }
});

test('the checked-in sitemap includes the pinned guide exactly once with its live date', () => {
  const xml = fs.readFileSync(new URL('../../sitemap.xml', import.meta.url), 'utf8');
  assert.equal(xml.split(`<loc>${pinnedUrl}</loc>`).length - 1, 1);
  assert.ok(xml.includes(`<loc>${pinnedUrl}</loc><lastmod>2026-12-12</lastmod>`));
});

test('still fails the artifact for a new post with unavailable detail', (t) => {
  const output = runPull(t, {
    posts: [{ slug: newSlug }],
    details: { [newSlug]: { status: 404 } },
  });
  assert.equal(output.result.status, 1);
  assert.match(output.result.stderr, /HTTP 404/);
  assert.deepEqual(output.dirs, [existingSlug, slug]);
});

test('still fails the artifact on a feed network error without exposing the token', (t) => {
  const output = runPull(t, { feed: { error: `Request failed for ${token}` } });
  assert.equal(output.result.status, 1);
  assert.match(output.result.stderr, /Published feed request failed/);
  assert.deepEqual(output.page, pinnedPage);
  assert.equal(output.sitemap, sitemap);
});
