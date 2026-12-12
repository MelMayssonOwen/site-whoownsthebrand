import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const slug = 'how-to-find-out-who-owns-a-brand-2026';
const existingSlug = 'existing-fixture';
const site = 'https://site.example';
const token = 'fixture-public-token';
const api = 'https://feed.example';
const canonical = `${site}/${slug}/`;
const pull = new URL('./pull.mjs', import.meta.url).href;
const fallback = Buffer.from(`<!doctype html>
<head>
<title>Fallback</title>
<meta name="description" content="Fallback">
<link rel="canonical" href="${canonical}">
<meta property="og:type" content="article">
<meta property="og:title" content="Fallback">
<meta property="og:description" content="Fallback">
<meta property="og:url" content="${canonical}">
<script type="application/ld+json">{"headline":"Fallback"}</script>
</head>
<main class="wrap">Fallback</main>\n`);
const existingPage = Buffer.from('<title>Fixture</title>\r\n<main>Fixture π</main>\r\n');
const otherEntry = `<url><loc>${site}/${existingSlug}/</loc><lastmod>2020-01-01</lastmod></url>`;
const sitemap = `<urlset>\n<url><loc>${canonical}</loc><lastmod>2020-01-01</lastmod></url>\n${otherEntry}\n</urlset>\n`;
const post = {
  slug,
  title: 'Fixture $10 & $&',
  excerpt: 'Fixture $20',
  bodyHtml: `<p><a href="https://timetopost.co/hosted/${token}/${slug}/">Fixture link</a></p>`,
  publishedAt: '2021-02-03T04:05:06.000Z',
};

function runPull(t, {
  artifact = '1',
  posts = [{ slug, url: 'https://unused.example/' }, { slug: existingSlug }],
  details = {},
  feed = { json: { posts } },
} = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ttp-pull-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.writeFileSync(path.join(root, 'CNAME'), 'site.example\n');
  fs.writeFileSync(path.join(root, 'sitemap.xml'), sitemap);
  for (const [dir, html] of [[slug, fallback], [existingSlug, existingPage]]) {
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
    page: fs.readFileSync(path.join(root, slug, 'index.html')),
    otherPage: fs.readFileSync(path.join(root, existingSlug, 'index.html')),
    sitemap: fs.readFileSync(path.join(root, 'sitemap.xml'), 'utf8'),
    dirs: fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).sort(),
  };
}

test('refreshes the listed canonical page in the artifact at its existing URL', (t) => {
  const output = runPull(t, { details: { [slug]: { json: { post } } } });
  assert.equal(output.result.status, 0, output.result.stderr);
  const html = output.page.toString();
  assert.ok(html.includes('<title>Fixture $10 &amp; $&amp;</title>'));
  assert.ok(html.includes('<meta property="og:title" content="Fixture $10 &amp; $&amp;">'));
  assert.ok(html.includes('<meta name="description" content="Fixture $20">'));
  assert.ok(html.includes(`<link rel="canonical" href="${canonical}">`));
  assert.ok(html.includes(`<meta property="og:url" content="${canonical}">`));
  assert.ok(html.includes(`<p><a href="${canonical}">Fixture link</a></p>`));
  assert.doesNotMatch(html, /Fallback|fixture-public-token/);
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
  assert.doesNotMatch(output.sitemap, /fixture-public-token/);
  assert.deepEqual(output.otherPage, existingPage);
  assert.deepEqual(output.dirs, [existingSlug, slug]);
});

test('skips existing pages outside artifact mode and without a public listing', (t) => {
  for (const options of [{ artifact: '0' }, { posts: [{ slug: existingSlug }] }]) {
    const output = runPull(t, options);
    assert.equal(output.result.status, 0, output.result.stderr);
    assert.deepEqual(output.page, fallback);
    assert.deepEqual(output.otherPage, existingPage);
    assert.equal(output.sitemap, sitemap);
  }
});

for (const [reason, detail] of Object.entries({
  'future timestamp': { json: { post: { ...post, publishedAt: '2999-01-01T00:00:00Z' } } },
  'explicit draft status': { json: { post: { ...post, status: 'draft' } } },
  'missing timestamp': { json: { post: { ...post, publishedAt: undefined } } },
  'invalid timestamp': { json: { post: { ...post, publishedAt: '2021-02-30T00:00:00Z' } } },
  'mismatching slug': { json: { post: { ...post, slug: 'other-fixture' } } },
  'missing post': { json: {} },
  'empty body': { json: { post: { ...post, bodyHtml: ' ' } } },
  'malformed metadata': { json: { post: { ...post, excerpt: {} } } },
  'bad JSON': { raw: 'invalid JSON' },
  'unavailable detail': { status: 404 },
  'network error': { error: `Request failed for ${token}` },
})) {
  test(`keeps the canonical fallback on ${reason}`, (t) => {
    const output = runPull(t, { details: { [slug]: detail } });
    assert.equal(output.result.status, 0, output.result.stderr);
    assert.deepEqual(output.page, fallback);
    assert.equal(output.sitemap, sitemap);
    assert.deepEqual(output.dirs, [existingSlug, slug]);
  });
}

test('still fails the artifact for a new post with unavailable detail', (t) => {
  const newSlug = 'new-fixture';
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
  assert.deepEqual(output.page, fallback);
  assert.equal(output.sitemap, sitemap);
});
