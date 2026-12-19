const express = require('express');
const { q, one, many } = require('../db');
const router = express.Router();

const PUB = `SELECT a.*, c.slug AS category_slug, c.name AS category_name FROM articles a
             LEFT JOIN categories c ON c.id=a.category_id WHERE a.status='published'`;

// Picks one live campaign for a placement and counts the impression.
async function ad(placement) {
  const c = await one(`SELECT * FROM campaigns WHERE active AND placement=$1
    AND (starts_on IS NULL OR starts_on <= CURRENT_DATE) AND (ends_on IS NULL OR ends_on >= CURRENT_DATE)
    ORDER BY random() LIMIT 1`, [placement]);
  if (c) await q('UPDATE campaigns SET impressions=impressions+1 WHERE id=$1', [c.id]);
  return c;
}

async function countView(articleId) {
  await q('UPDATE articles SET views=views+1 WHERE id=$1', [articleId]);
  await q(`INSERT INTO views_hourly (hour, count) VALUES (date_trunc('hour', now()), 1)
           ON CONFLICT (hour) DO UPDATE SET count=views_hourly.count+1`);
}
async function countPage() {
  await q(`INSERT INTO views_hourly (hour, count) VALUES (date_trunc('hour', now()), 1)
           ON CONFLICT (hour) DO UPDATE SET count=views_hourly.count+1`);
}

router.get('/', async (req, res) => {
  const latest = await many(PUB + ' ORDER BY a.published_at DESC LIMIT 60');
  const lead = latest.find(a => !a.sponsored_label && a.category_slug !== 'videos') || latest[0] || null;
  const breaking = latest.filter(a => a.breaking && Date.now() - new Date(a.published_at) < 864e5).slice(0, 6);
  const mostRead = await many(PUB + ` AND a.published_at > now() - interval '7 days' ORDER BY a.views DESC LIMIT 5`);
  const bySection = {};
  for (const a of latest) {
    if (lead && a.id === lead.id) continue;
    (bySection[a.category_slug] = bySection[a.category_slug] || []).push(a);
  }
  await countPage();
  res.render('home', {
    lead, breaking: breaking.length ? breaking : latest.slice(0, 5), mostRead, bySection,
    adTop: await ad('home_top'), adSide: await ad('sidebar'), videoAd: await ad('video'),
    title: null, description: res.locals.site.tagline,
  });
});

router.get('/section/:slug', async (req, res, next) => {
  const cat = await one('SELECT * FROM categories WHERE slug=$1', [req.params.slug]);
  if (!cat) return next();
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const list = await many(PUB + ' AND a.category_id=$1 ORDER BY a.published_at DESC LIMIT 21 OFFSET $2', [cat.id, (page - 1) * 20]);
  await countPage();
  res.render('section', { cat, list: list.slice(0, 20), more: list.length > 20, page, adTop: await ad('section_top'), adSide: await ad('sidebar'), title: cat.heading, description: cat.heading + ' from ' + res.locals.site.site_name });
});

// Latest and trending lists for the section bar.
router.get('/latest', async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const list = await many(PUB + ' ORDER BY a.published_at DESC LIMIT 21 OFFSET $1', [(page - 1) * 20]);
  await countPage();
  res.render('section', { cat: { name: 'Latest', heading: 'Latest news' }, list: list.slice(0, 20), more: list.length > 20, page, adTop: await ad('section_top'), adSide: await ad('sidebar'), title: 'Latest news', description: 'The newest stories from ' + res.locals.site.site_name });
});
router.get('/trending', async (req, res) => {
  let list = await many(PUB + ` AND a.published_at > now() - interval '3 days' ORDER BY a.views DESC, a.published_at DESC LIMIT 20`);
  if (list.length < 6) list = await many(PUB + ` ORDER BY a.views DESC, a.published_at DESC LIMIT 20`);
  await countPage();
  res.render('section', { cat: { name: 'Trending', heading: 'Trending now' }, list, more: false, page: 1, adTop: await ad('section_top'), adSide: await ad('sidebar'), title: 'Trending now', description: 'Most-read stories on ' + res.locals.site.site_name });
});

// Sports hub: live scores, results, fixtures, tables, top scorers, highlights and sports news.
const sports = require('../sports');
router.get('/sports', async (req, res) => {
  const { comps } = await sports.config();
  const comp = comps.includes(String(req.query.comp || '').toUpperCase()) ? String(req.query.comp).toUpperCase() : comps[0];
  const cat = await one(`SELECT * FROM categories WHERE slug='sports'`);
  const [m, tbl, sc, hl, news] = await Promise.all([
    sports.matches(), comp ? sports.table(comp) : null, comp ? sports.scorers(comp) : null, sports.highlights(),
    cat ? many(PUB + ' AND a.category_id=$1 ORDER BY a.published_at DESC LIMIT 12', [cat.id]) : [],
  ]);
  const videos = news.filter(a => a.video_url);
  await countPage();
  res.render('sports', {
    m, tbl, sc, hl, news, videos, comp, comps, names: sports.COMP_NAMES,
    tab: ['live', 'results', 'tables', 'highlights', 'news'].includes(req.query.tab) ? req.query.tab : (m.ok && m.live.length ? 'live' : 'results'),
    adSide: await ad('sidebar'), title: 'Sports: live scores, results and highlights', description: 'Live football scores, results, tables and official highlights on ' + res.locals.site.site_name,
  });
});
router.get('/sports/live.json', async (req, res) => {
  const m = await sports.matches();
  res.set('Cache-Control', 'no-store').json(m.ok ? { ok: true, live: m.live } : { ok: false });
});

router.get('/article/:slug', async (req, res, next) => {
  const a = await one(PUB + ' AND a.slug=$1', [req.params.slug]);
  if (!a) return next();
  await countView(a.id);
  const sources = await many('SELECT url, title FROM sources WHERE article_id=$1 ORDER BY id', [a.id]);
  const approvers = await many('SELECT u.name FROM approvals ap JOIN users u ON u.id=ap.user_id WHERE ap.article_id=$1', [a.id]);
  const author = a.author_id ? await one('SELECT name FROM users WHERE id=$1', [a.author_id]) : null;
  const related = await many(PUB + ' AND a.category_id=$1 AND a.id<>$2 ORDER BY a.published_at DESC LIMIT 4', [a.category_id, a.id]);
  res.render('article', { a, sources, approvers, author, related, adIn: await ad('in_article'), adSide: await ad('sidebar'), title: a.seo_title || a.title, description: a.seo_description || a.dek, image: a.image_url });
});

router.get('/search', async (req, res) => {
  const term = String(req.query.q || '').trim().slice(0, 100);
  const list = term ? await many(PUB + ` AND (a.title ILIKE $1 OR a.dek ILIKE $1 OR a.body ILIKE $1 OR $2 = ANY(a.tags)) ORDER BY a.published_at DESC LIMIT 40`, ['%' + term.replace(/[%_]/g, '') + '%', term.toLowerCase()]) : [];
  res.render('search', { term, list, title: term ? 'Search: ' + term : 'Search', description: '' });
});

// Ad click tracking. Only redirects to http(s) URLs stored on a campaign.
router.get('/go/:id', async (req, res, next) => {
  const c = await one('SELECT id, link_url FROM campaigns WHERE id=$1', [parseInt(req.params.id, 10) || 0]);
  if (!c || !/^https?:\/\//i.test(c.link_url || '')) return next();
  await q('UPDATE campaigns SET clicks=clicks+1 WHERE id=$1', [c.id]);
  res.redirect(302, c.link_url);
});

const base = req => (process.env.PUBLIC_URL || (req.protocol + '://' + req.get('host'))).replace(/\/$/, '');
const x = s => String(s || '').replace(/[<>&'"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' }[c]));

router.get('/robots.txt', (req, res) => res.type('text/plain').send(`User-agent: *\nDisallow: /admin\nDisallow: /api\nSitemap: ${base(req)}/sitemap.xml\n`));

router.get('/sitemap.xml', async (req, res) => {
  const list = await many(`SELECT slug, updated_at, published_at, title FROM articles WHERE status='published' ORDER BY published_at DESC LIMIT 5000`);
  const cats = await many('SELECT slug FROM categories');
  const b = base(req), site = res.locals.site;
  const recent = list.filter(a => Date.now() - new Date(a.published_at) < 2 * 864e5);
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
<url><loc>${b}/</loc><changefreq>always</changefreq></url>
${cats.map(c => `<url><loc>${b}/section/${c.slug}</loc><changefreq>hourly</changefreq></url>`).join('\n')}
${list.map(a => `<url><loc>${b}/article/${x(a.slug)}</loc><lastmod>${new Date(a.updated_at).toISOString()}</lastmod>${recent.includes(a) ? `<news:news><news:publication><news:name>${x(site.site_name)}</news:name><news:language>en</news:language></news:publication><news:publication_date>${new Date(a.published_at).toISOString()}</news:publication_date><news:title>${x(a.title)}</news:title></news:news>` : ''}</url>`).join('\n')}
</urlset>`);
});

router.get('/rss.xml', async (req, res) => {
  const list = await many(PUB + ' ORDER BY a.published_at DESC LIMIT 50');
  const b = base(req), s = res.locals.site;
  res.type('application/rss+xml').send(`<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>${x(s.site_name)}</title><link>${b}/</link><description>${x(s.tagline)}</description>
${list.map(a => `<item><title>${x(a.title)}</title><link>${b}/article/${x(a.slug)}</link><guid>${b}/article/${x(a.slug)}</guid><description>${x(a.dek)}</description><category>${x(a.category_name)}</category><pubDate>${new Date(a.published_at).toUTCString()}</pubDate></item>`).join('\n')}
</channel></rss>`);
});

router.get('/ads.txt', (req, res, next) => {
  const c = res.locals.site.adsense_client;
  if (!c) return next();
  res.type('text/plain').send(`google.com, ${c.replace(/^ca-/, '')}, DIRECT, f08c47fec0942fa0\n`);
});

module.exports = router;
