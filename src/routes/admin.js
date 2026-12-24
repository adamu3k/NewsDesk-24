const express = require('express');
const path = require('path');
const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const { q, one, many, log, settings, setSetting } = require('../db');
const pipeline = require('../pipeline');
const automation = require('../automation');
const ai = require('../ai');
const router = express.Router();

const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '..', '..', 'uploads');
const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => cb(null, Date.now() + '-' + crypto.randomBytes(4).toString('hex') + (path.extname(file.originalname).toLowerCase().replace(/[^.a-z0-9]/g, '') || '.jpg')),
  }),
  limits: { fileSize: 8 * 1024 * 1024 },
  fileFilter: (req, file, cb) => cb(null, /^image\/(jpeg|png|webp|gif)$/.test(file.mimetype)),
});

// ---------- helpers ----------
const h = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const flash = (req, type, msg) => { req.session.flash = { type, msg }; };
// For form actions: run, flash any error, go back.
const act = (fn, back) => h(async (req, res) => {
  try { const msg = await fn(req, res); if (res.headersSent) return; if (msg) flash(req, 'ok', msg); }
  catch (e) { flash(req, 'err', e.message); }
  if (!res.headersSent) res.redirect(typeof back === 'function' ? back(req) : (back || req.get('referer') || '/admin'));
});
const requireLogin = (req, res, next) => {
  if (req.session.user) return next();
  if (req.path.startsWith('/app/api/')) return res.status(401).json({ ok: false, error: 'signed_out' });
  if (req.method === 'GET') req.session.returnTo = req.originalUrl;
  res.redirect('/admin/login');
};
const requireRole = (...roles) => (req, res, next) => roles.includes(req.session.user?.role) ? next() : res.status(403).render('404', { error: 'You do not have permission for this page.' });
const csrf = (req, res, next) => {
  if (req.method !== 'POST') return next();
  const t = String(req.body?._csrf || req.query._csrf || '');
  if (!req.session.csrf || t !== req.session.csrf) return res.status(403).render('404', { error: 'Your session expired. Go back, refresh the page and try again.' });
  next();
};
const int = v => parseInt(v, 10) || 0;

// ---------- login ----------
const attempts = new Map();
router.get('/login', (req, res) => req.session.user ? res.redirect('/admin') : res.render('admin/login', { title: 'Sign in' }));
router.post('/login', csrf, h(async (req, res) => {
  const ip = req.ip, a = attempts.get(ip) || { n: 0, t: Date.now() };
  if (Date.now() - a.t > 15 * 60000) { a.n = 0; a.t = Date.now(); }
  if (a.n >= 8) { flash(req, 'err', 'Too many attempts. Wait 15 minutes.'); return res.redirect('/admin/login'); }
  const u = await one('SELECT * FROM users WHERE email=$1 AND active', [String(req.body.email || '').trim().toLowerCase()]);
  if (!u || !(await bcrypt.compare(String(req.body.password || ''), u.password_hash))) {
    a.n++; attempts.set(ip, a);
    flash(req, 'err', 'Wrong email or password.'); return res.redirect('/admin/login');
  }
  attempts.delete(ip);
  const returnTo = req.session.returnTo;
  req.session.regenerate(err => {
    if (err) throw err;
    req.session.user = { id: u.id, name: u.name, email: u.email, role: u.role };
    if (req.body.remember === 'on') req.session.cookie.maxAge = 30 * 24 * 3600 * 1000;
    const back = /^\/admin(\/[\w\/-]*)?$/.test(returnTo || '') ? returnTo : '/admin';
    req.session.save(() => res.redirect(back));
  });
}));
router.post('/logout', csrf, (req, res) => req.session.destroy(() => res.redirect('/admin/login')));

router.use(requireLogin, csrf);
router.use('/app', require('./app'));
router.use(h(async (req, res, next) => { const st = await ai.status(); res.locals.aiOn = st.ok; res.locals.aiStatus = st; res.locals.STAGE_LABEL = pipeline.STAGE_LABEL; next(); }));

// ---------- dashboard ----------
const DEPTS = [
  ['Chief AI Administrator', 'Controls operations', 'CA'], ['News AI', 'Finds and drafts news', 'N'], ['Editor AI', 'Edits articles', 'E'],
  ['Fact Checker AI', 'Verifies information', 'F'], ['SEO AI', 'Improves Google visibility', 'S'], ['Advertising AI', 'Manages advertising', 'Ad'],
  ['Social Media AI', 'Distributes stories', 'So'], ['Finance AI', 'Tracks advertising income', 'Fi'], ['Analytics AI', 'Monitors website traffic', 'An'],
];
router.get('/', h(async (req, res) => {
  const s = res.locals.site;
  const counts = Object.fromEntries((await many(`SELECT status, count(*)::int n FROM articles GROUP BY status`)).map(r => [r.status, r.n]));
  const viewsToday = (await one(`SELECT COALESCE(sum(count),0)::int n FROM views_hourly WHERE hour >= date_trunc('day', now())`)).n;
  const viewsYday = (await one(`SELECT COALESCE(sum(count),0)::int n FROM views_hourly WHERE hour >= date_trunc('day', now()) - interval '1 day' AND hour < now() - interval '1 day'`)).n;
  const pubToday = (await one(`SELECT count(*)::int n FROM articles WHERE status='published' AND published_at >= date_trunc('day', now())`)).n;
  const sens = (await one(`SELECT count(*)::int n FROM articles WHERE status='review' AND sensitive`)).n;
  const aiUnreviewed = (await one(`SELECT count(*)::int n FROM articles WHERE status='published' AND ai_published AND reviewed_by IS NULL`)).n;
  const revMonth = (await one(`SELECT COALESCE(sum(amount),0) n FROM revenue WHERE received_on >= date_trunc('month', CURRENT_DATE)`)).n;
  const hourly = await many(`SELECT extract(hour from hour AT TIME ZONE 'Africa/Accra')::int h, count FROM views_hourly WHERE hour >= date_trunc('day', now())`);
  const hours = Array(24).fill(0); hourly.forEach(r => { hours[r.h] = r.count; });
  const last = Object.fromEntries((await many(`SELECT DISTINCT ON (dept) dept, at, message FROM activity ORDER BY dept, at DESC`)).map(r => [r.dept, r]));
  const camps = (await one(`SELECT count(*)::int n FROM campaigns WHERE active`)).n;
  const feeds = (await one(`SELECT count(*)::int n FROM feeds WHERE active`)).n;
  const work = {
    'Chief AI Administrator': s.auto_pipeline === 'true' ? 'Auto-run on' : 'Auto-run off',
    'News AI': (counts.draft || 0) + ' drafts · ' + feeds + ' feeds', 'Editor AI': (counts.edit || 0) + ' editing',
    'Fact Checker AI': (counts.fact || 0) + ' checking', 'SEO AI': (counts.seo || 0) + ' optimising',
    'Advertising AI': camps + ' live campaigns', 'Social Media AI': s.n8n_publish_webhook ? 'Connected to n8n' : 'n8n not connected',
    'Finance AI': req.app.locals.money(revMonth, s.currency) + ' this month', 'Analytics AI': req.app.locals.num(viewsToday) + ' views today',
  };
  const activity = await many('SELECT * FROM activity ORDER BY at DESC LIMIT 40');
  res.render('admin/dashboard', { title: 'Control centre', aiUnreviewed, counts, viewsToday, viewsYday, pubToday, sens, revMonth, hours, DEPTS, last, work, activity, running: automation.isRunning() });
}));

router.post('/autorun', requireRole('admin', 'editor'), act(async (req) => {
  automation.autoRun({ force: true }).catch(e => log('Chief AI Administrator', 'Cycle failed: ' + e.message));
  return 'News cycle started. Refresh in a minute to see progress. Stories stop at Human approval.';
}, '/admin'));

// ---------- pipeline ----------
router.get('/pipeline', h(async (req, res) => {
  const rows = await many(`SELECT a.id, a.title, a.status, a.sensitive, a.ai_assisted, a.updated_at, a.facts_verified_by, c.name AS category_name,
    (SELECT count(*)::int FROM sources s WHERE s.article_id=a.id) AS n_sources,
    (SELECT count(*)::int FROM approvals ap WHERE ap.article_id=a.id) AS n_approvals
    FROM articles a LEFT JOIN categories c ON c.id=a.category_id WHERE a.status IN ('draft','edit','fact','seo','review') ORDER BY a.updated_at DESC`);
  res.render('admin/pipeline', { title: 'Story pipeline', rows, STAGES: pipeline.STAGES });
}));

// ---------- articles ----------
router.get('/articles', h(async (req, res) => {
  const status = String(req.query.status || '');
  const term = String(req.query.q || '').trim();
  const aiOnly = req.query.ai === 'unreviewed';
  const rows = await many(`SELECT a.id, a.title, a.slug, a.status, a.sensitive, a.views, a.published_at, a.updated_at, a.ai_published, a.reviewed_by, c.name AS category_name
    FROM articles a LEFT JOIN categories c ON c.id=a.category_id
    WHERE ($1='' OR a.status=$1) AND ($2='' OR a.title ILIKE '%'||$2||'%') AND (NOT $3 OR (a.ai_published AND a.reviewed_by IS NULL AND a.status='published'))
    ORDER BY a.updated_at DESC LIMIT 200`, [status, term, aiOnly]);
  res.render('admin/articles', { title: aiOnly ? 'Published by AI, awaiting review' : 'All stories', rows, status, term, aiOnly });
}));

router.get('/articles/new', (req, res) => res.render('admin/edit', { title: 'New story', a: { id: 0, title: '', dek: '', body: '', status: 'draft', tags: [] }, sources: [], approvals: [], blockers: [] }));

function articleFields(b) {
  return {
    title: String(b.title || '').trim().slice(0, 200),
    dek: String(b.dek || '').trim().slice(0, 400),
    body: String(b.body || ''),
    category_id: int(b.category_id) || null,
    video_url: /^https:\/\//.test(b.video_url || '') ? b.video_url.trim() : null,
    sponsored_label: String(b.sponsored_label || '').trim().slice(0, 60) || null,
    breaking: b.breaking === 'on',
    seo_title: String(b.seo_title || '').trim().slice(0, 80) || null,
    seo_description: String(b.seo_description || '').trim().slice(0, 200) || null,
    tags: String(b.tags || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean).slice(0, 10),
  };
}

router.post('/articles', upload.single('image'), act(async (req, res) => {
  const f = articleFields(req.body);
  if (!f.title) throw new Error('A headline is required.');
  const id = await pipeline.createArticle({ ...f, author_id: req.session.user.id });
  await q('UPDATE articles SET video_url=$2, sponsored_label=$3, breaking=$4, image_url=$5 WHERE id=$1', [id, f.video_url, f.sponsored_label, f.breaking, req.file ? '/uploads/' + req.file.filename : null]);
  await log(req.session.user.name, `Created "${f.title}"`, id);
  res.redirect('/admin/articles/' + id);
}));

router.get('/articles/:id', h(async (req, res, next) => {
  const a = await pipeline.getArticle(int(req.params.id));
  if (!a) return next();
  const sources = await pipeline.getSources(a.id);
  const approvals = await pipeline.getApprovals(a.id);
  const blockers = a.status === 'review' ? await pipeline.blockers(a, sources) : [];
  const verifier = a.facts_verified_by ? await one('SELECT name FROM users WHERE id=$1', [a.facts_verified_by]) : null;
  const history = await many('SELECT * FROM activity WHERE article_id=$1 ORDER BY at DESC LIMIT 30', [a.id]);
  const reviewer = a.reviewed_by ? await one('SELECT name FROM users WHERE id=$1', [a.reviewed_by]) : null;
  const aiBlock = a.status === 'review' ? await pipeline.aiPublishBlockers(a, sources) : [];
  res.render('admin/edit', { title: a.title, a, sources, approvals, blockers, verifier, history, reviewer, aiBlock, needSrc: pipeline.requiredSources(a), needAppr: pipeline.requiredApprovals(a) });
}));

router.post('/articles/:id', upload.single('image'), act(async (req) => {
  const id = int(req.params.id);
  const a = await pipeline.getArticle(id);
  if (!a) throw new Error('Story not found');
  const f = articleFields(req.body);
  if (!f.title) throw new Error('A headline is required.');
  const changedText = f.title !== a.title || f.dek !== a.dek || f.body !== a.body;
  const img = req.file ? '/uploads/' + req.file.filename : (req.body.remove_image === 'on' ? null : a.image_url);
  await q(`UPDATE articles SET title=$2, dek=$3, body=$4, category_id=$5, video_url=$6, sponsored_label=$7, breaking=$8, seo_title=$9, seo_description=$10, tags=$11, image_url=$12, updated_at=now()
    ${changedText && a.status !== 'published' ? ', facts_verified_by=NULL' : ''} WHERE id=$1`,
    [id, f.title, f.dek, f.body, f.category_id, f.video_url, f.sponsored_label, f.breaking, f.seo_title, f.seo_description, f.tags, img]);
  // Any text change on a story under approval resets approvals: what was approved is no longer what will publish.
  if (changedText && a.status === 'review') await q('DELETE FROM approvals WHERE article_id=$1', [id]);
  await log(req.session.user.name, `Saved "${f.title}"` + (changedText && a.status === 'review' ? ' (text changed, approvals reset)' : ''), id);
  return 'Saved.';
}, req => '/admin/articles/' + req.params.id));

router.post('/articles/:id/run', act(async (req) => {
  const held = await pipeline.runStage(int(req.params.id), req.session.user.name);
  if (held) throw new Error(held);
  return 'AI step finished. The story moved to the next stage.';
}));
router.post('/articles/:id/advance', act(async (req) => { await pipeline.advance(int(req.params.id), req.session.user.name); return 'Moved forward.'; }));
router.post('/articles/:id/back', act(async (req) => {
  const id = int(req.params.id);
  await q(`UPDATE articles SET status='edit', facts_verified_by=NULL, updated_at=now() WHERE id=$1`, [id]);
  await q('DELETE FROM approvals WHERE article_id=$1', [id]);
  await log(req.session.user.name, 'Sent back to editing' + (req.body.reason ? ': ' + String(req.body.reason).slice(0, 300) : ''), id);
  return 'Sent back to editing.';
}));
router.post('/articles/:id/verify', requireRole('admin', 'editor'), act(async (req) => {
  const id = int(req.params.id);
  await q('UPDATE articles SET facts_verified_by=$2 WHERE id=$1', [id, req.session.user.id]);
  await log(req.session.user.name, 'Confirmed every claim has been checked', id);
  return 'Marked as fact-checked by you.';
}));
router.post('/articles/:id/sensitive', requireRole('admin', 'editor'), act(async (req) => {
  const id = int(req.params.id), on = req.body.on === '1';
  await q('UPDATE articles SET sensitive=$2, sensitive_reason=$3 WHERE id=$1', [id, on, on ? 'Marked by ' + req.session.user.name : null]);
  await q('DELETE FROM approvals WHERE article_id=$1', [id]);
  await log(req.session.user.name, on ? 'Marked as sensitive' : 'Removed sensitive flag', id);
  return on ? 'Marked sensitive: 2 sources and 2 approvals now required.' : 'Sensitive flag removed.';
}));
router.post('/articles/:id/approve', act(async (req) => {
  const published = await pipeline.approve(int(req.params.id), req.session.user);
  return published ? 'Approved and published.' : 'Your approval is recorded. A second editor must approve this sensitive story.';
}));
router.post('/articles/:id/unpublish', requireRole('admin', 'editor'), act(async (req) => {
  const id = int(req.params.id);
  await q(`UPDATE articles SET status='review', updated_at=now() WHERE id=$1`, [id]);
  await q('DELETE FROM approvals WHERE article_id=$1', [id]);
  await log(req.session.user.name, 'Unpublished the story', id);
  return 'Unpublished. The story is back at Human approval.';
}));
router.post('/articles/:id/reviewed', requireRole('admin', 'editor'), act(async (req) => {
  const id = int(req.params.id);
  await q('UPDATE articles SET reviewed_by=$2 WHERE id=$1', [id, req.session.user.id]);
  await log(req.session.user.name, 'Reviewed a story the AI published', id);
  return 'Marked as reviewed.';
}));
router.post('/articles/:id/reject', requireRole('admin', 'editor'), act(async (req) => {
  await pipeline.setStatus(int(req.params.id), 'rejected', req.session.user.name, 'Rejected the story');
  return 'Rejected.';
}));
router.post('/articles/:id/delete', requireRole('admin'), act(async (req, res) => {
  await q('DELETE FROM articles WHERE id=$1', [int(req.params.id)]);
  flash(req, 'ok', 'Deleted.');
  res.redirect('/admin/articles');
}));
router.post('/articles/:id/sources', act(async (req) => {
  const url = String(req.body.url || '').trim();
  if (!/^https?:\/\/\S+$/.test(url)) throw new Error('Enter a full source link starting with http:// or https://');
  await q('INSERT INTO sources (article_id, url, title, added_by) VALUES ($1,$2,$3,$4)', [int(req.params.id), url, String(req.body.title || '').slice(0, 200), req.session.user.name]);
  await log(req.session.user.name, 'Added source ' + url, int(req.params.id));
  return 'Source added.';
}));
router.post('/articles/:id/sources/:sid/delete', act(async (req) => {
  await q('DELETE FROM sources WHERE id=$1 AND article_id=$2', [int(req.params.sid), int(req.params.id)]);
  return 'Source removed.';
}));
// Run one AI department on demand, without changing the stage.
router.post('/articles/:id/ai/:dept', act(async (req) => {
  const id = int(req.params.id), a = await pipeline.getArticle(id), dept = req.params.dept;
  if (a.status === 'published' && dept !== 'social') throw new Error('Unpublish the story before changing its text.');
  if (dept === 'edit') { const r = await ai.editStory(a); await q('UPDATE articles SET title=$2,dek=$3,body=$4,editor_notes=$5,ai_assisted=true,facts_verified_by=NULL,updated_at=now() WHERE id=$1', [id, r.title || a.title, r.dek || a.dek, r.body || a.body, r.notes || '']); await q('DELETE FROM approvals WHERE article_id=$1', [id]); await log('Editor AI', 'Edited on request', id); }
  else if (dept === 'fact') { const src = await pipeline.getSources(id); const r = await ai.factCheck(a, src); const local = pipeline.detectSensitive(a); const sens = a.sensitive || !!r.sensitive || !!local; await q('UPDATE articles SET fact_report=$2, sensitive=$3, sensitive_reason=$4, facts_verified_by=NULL WHERE id=$1', [id, r, sens, sens ? (a.sensitive_reason || r.sensitive_reason || local) : null]); await log('Fact Checker AI', 'Checked on request', id); }
  else if (dept === 'seo') { const r = await ai.seo(a); await q('UPDATE articles SET seo_title=$2, seo_description=$3, tags=$4 WHERE id=$1', [id, r.seo_title, r.seo_description, (r.tags || []).slice(0, 8)]); await log('SEO AI', 'Optimised on request', id); }
  else if (dept === 'social') { const url = (process.env.PUBLIC_URL || '') + '/article/' + a.slug; const r = await ai.social(a, url); await q('UPDATE articles SET social_posts=$2 WHERE id=$1', [id, r]); await log('Social Media AI', 'Wrote posts on request', id); }
  else throw new Error('Unknown AI department.');
  return 'AI finished. Review the changes below.';
}));

// ---------- feeds (News AI sources) ----------
router.get('/feeds', h(async (req, res) => {
  const feeds = await many('SELECT f.*, c.name AS category_name FROM feeds f LEFT JOIN categories c ON c.id=f.category_id ORDER BY f.name');
  const items = await many(`SELECT fi.*, f.name AS feed_name FROM feed_items fi JOIN feeds f ON f.id=fi.feed_id ORDER BY fi.published_at DESC NULLS LAST, fi.id DESC LIMIT 60`);
  res.render('admin/feeds', { title: 'News sources', feeds, items });
}));
router.post('/feeds', requireRole('admin', 'editor'), act(async (req) => {
  const url = String(req.body.url || '').trim();
  if (!/^https?:\/\/\S+$/.test(url)) throw new Error('Enter the full RSS feed link.');
  const r = await one('INSERT INTO feeds (name, url, category_id) VALUES ($1,$2,$3) ON CONFLICT (url) DO NOTHING RETURNING *', [String(req.body.name || url).slice(0, 100), url, int(req.body.category_id) || null]);
  if (!r) throw new Error('That feed is already added.');
  const n = await automation.fetchFeed(r);
  return `Feed added. Found ${n} items.`;
}));
router.post('/feeds/:id/toggle', requireRole('admin', 'editor'), act(async (req) => { await q('UPDATE feeds SET active = NOT active WHERE id=$1', [int(req.params.id)]); return 'Updated.'; }));
router.post('/feeds/:id/delete', requireRole('admin', 'editor'), act(async (req) => { await q('DELETE FROM feeds WHERE id=$1', [int(req.params.id)]); return 'Feed removed.'; }));
router.post('/feeds/fetch', act(async () => `Fetched ${await automation.fetchAllFeeds()} new items.`));
router.post('/feed-items/:id/draft', act(async (req, res) => {
  const id = await pipeline.draftFromFeedItem(int(req.params.id), 'News AI');
  flash(req, 'ok', 'News AI wrote a draft. Check it carefully.');
  res.redirect('/admin/articles/' + id);
}));

// ---------- advertising ----------
router.get('/ads', h(async (req, res) => {
  const camps = await many(`SELECT c.*, COALESCE((SELECT sum(amount) FROM revenue r WHERE r.campaign_id=c.id),0) AS earned FROM campaigns c ORDER BY active DESC, created_at DESC`);
  res.render('admin/ads', { title: 'Advertising', camps });
}));
router.post('/ads', requireRole('admin', 'editor'), upload.single('image'), act(async (req) => {
  const b = req.body;
  const link = /^https?:\/\//.test(b.link_url || '') ? b.link_url.trim() : null;
  const video = /^https:\/\//.test(b.video_url || '') ? b.video_url.trim() : null;
  await q(`INSERT INTO campaigns (advertiser, type, placement, image_url, link_url, headline, video_url, starts_on, ends_on, budget)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [String(b.advertiser || '').slice(0, 100) || 'Unnamed', b.type, b.placement, req.file ? '/uploads/' + req.file.filename : null, link, String(b.headline || '').slice(0, 140) || null, video, b.starts_on || null, b.ends_on || null, Number(b.budget) || 0]);
  await log('Advertising AI', `Booked ${b.type} campaign for ${b.advertiser} (${b.placement})`);
  return 'Campaign added.';
}));
router.post('/ads/:id/toggle', requireRole('admin', 'editor'), act(async (req) => { await q('UPDATE campaigns SET active = NOT active WHERE id=$1', [int(req.params.id)]); return 'Updated.'; }));
router.post('/ads/:id/delete', requireRole('admin'), act(async (req) => { await q('DELETE FROM campaigns WHERE id=$1', [int(req.params.id)]); return 'Campaign deleted.'; }));
router.post('/ads/adsense', requireRole('admin'), act(async (req) => {
  const c = String(req.body.adsense_client || '').trim();
  if (c && !/^ca-pub-\d{10,20}$/.test(c)) throw new Error('AdSense client should look like ca-pub-1234567890123456');
  await setSetting('adsense_client', c);
  await setSetting('adsense_slot_home', String(req.body.adsense_slot_home || '').replace(/\D/g, ''));
  await setSetting('adsense_slot_article', String(req.body.adsense_slot_article || '').replace(/\D/g, ''));
  return 'AdSense settings saved.';
}));

// ---------- finance ----------
router.get('/finance', h(async (req, res) => {
  const bySource = await many(`SELECT source, sum(amount) total FROM revenue WHERE received_on >= date_trunc('month', CURRENT_DATE) GROUP BY source ORDER BY total DESC`);
  const months = await many(`SELECT to_char(date_trunc('month', received_on), 'Mon YYYY') m, date_trunc('month', received_on) d, sum(amount) total FROM revenue
    WHERE received_on >= date_trunc('month', CURRENT_DATE) - interval '5 months' GROUP BY 1,2 ORDER BY 2`);
  const entries = await many(`SELECT r.*, c.advertiser FROM revenue r LEFT JOIN campaigns c ON c.id=r.campaign_id ORDER BY received_on DESC, id DESC LIMIT 50`);
  const camps = await many('SELECT id, advertiser, type FROM campaigns ORDER BY advertiser');
  res.render('admin/finance', { title: 'Finance', bySource, months, entries, camps, brief: req.session.brief || null });
}));
router.post('/finance', requireRole('admin', 'editor'), act(async (req) => {
  const b = req.body, amt = Number(b.amount);
  if (!(amt > 0)) throw new Error('Enter an amount above zero.');
  await q('INSERT INTO revenue (source, campaign_id, amount, received_on, note) VALUES ($1,$2,$3,COALESCE($4::date,CURRENT_DATE),$5)', [b.source, int(b.campaign_id) || null, amt, b.received_on || null, String(b.note || '').slice(0, 200)]);
  await log('Finance AI', `Recorded ${b.source} income of ${amt.toFixed(2)}`);
  return 'Income recorded.';
}));
router.post('/finance/:id/delete', requireRole('admin'), act(async (req) => { await q('DELETE FROM revenue WHERE id=$1', [int(req.params.id)]); return 'Entry deleted.'; }));
router.post('/finance/brief', act(async (req) => {
  const bySource = await many(`SELECT source, sum(amount)::float total FROM revenue WHERE received_on >= date_trunc('month', CURRENT_DATE) GROUP BY source`);
  const last = await many(`SELECT source, sum(amount)::float total FROM revenue WHERE received_on >= date_trunc('month', CURRENT_DATE) - interval '1 month' AND received_on < date_trunc('month', CURRENT_DATE) GROUP BY source`);
  const camps = await many(`SELECT advertiser, type, placement, impressions, clicks FROM campaigns WHERE active`);
  const r = await ai.financeBrief({ currency: res_currency(await settings()), this_month: bySource, last_month: last, campaigns: camps, target: Number((await settings()).monthly_revenue_target) });
  req.session.brief = { text: r.brief, at: new Date() };
  await log('Finance AI', 'Wrote a revenue brief');
  return 'Finance AI brief ready.';
}));
const res_currency = s => s.currency || 'GH₵';

// ---------- analytics ----------
router.get('/analytics', h(async (req, res) => {
  const days = await many(`SELECT to_char(date_trunc('day', hour AT TIME ZONE 'Africa/Accra'),'DD Mon') d, date_trunc('day', hour AT TIME ZONE 'Africa/Accra') k, sum(count)::int n
    FROM views_hourly WHERE hour >= now() - interval '14 days' GROUP BY 1,2 ORDER BY 2`);
  const top = await many(`SELECT a.id, a.title, a.slug, a.views, a.published_at, c.name AS category_name FROM articles a LEFT JOIN categories c ON c.id=a.category_id
    WHERE a.status='published' AND a.published_at > now() - interval '30 days' ORDER BY a.views DESC LIMIT 15`);
  const byCat = await many(`SELECT c.name, sum(a.views)::int n, count(*)::int stories FROM articles a JOIN categories c ON c.id=a.category_id
    WHERE a.status='published' AND a.published_at > now() - interval '30 days' GROUP BY c.name ORDER BY n DESC`);
  const ads = await many(`SELECT advertiser, type, impressions, clicks FROM campaigns WHERE impressions>0 ORDER BY impressions DESC LIMIT 10`);
  res.render('admin/analytics', { title: 'Analytics', days, top, byCat, ads });
}));

// ---------- users ----------
router.get('/users', requireRole('admin'), h(async (req, res) => {
  res.render('admin/users', { title: 'Users', users: await many('SELECT id, email, name, role, active, created_at FROM users ORDER BY created_at') });
}));
router.post('/users', requireRole('admin'), act(async (req) => {
  const b = req.body;
  if (String(b.password || '').length < 10) throw new Error('Password must be at least 10 characters.');
  if (!['admin', 'editor', 'writer'].includes(b.role)) throw new Error('Pick a role.');
  await q('INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,$4)', [String(b.email).trim().toLowerCase(), String(b.name).trim(), await bcrypt.hash(b.password, 12), b.role]);
  await log(req.session.user.name, `Added user ${b.email} as ${b.role}`);
  return 'User added.';
}));
router.post('/users/:id', requireRole('admin'), act(async (req) => {
  const id = int(req.params.id), b = req.body;
  if (id === req.session.user.id && (b.role !== 'admin' || b.active !== 'on')) throw new Error('You cannot remove your own admin access.');
  await q('UPDATE users SET role=$2, active=$3 WHERE id=$1', [id, ['admin', 'editor', 'writer'].includes(b.role) ? b.role : 'writer', b.active === 'on']);
  if (b.password) {
    if (b.password.length < 10) throw new Error('Password must be at least 10 characters.');
    await q('UPDATE users SET password_hash=$2 WHERE id=$1', [id, await bcrypt.hash(b.password, 12)]);
  }
  return 'User updated.';
}));
router.get('/account', (req, res) => res.render('admin/account', { title: 'My account' }));
router.post('/account', act(async (req) => {
  const u = await one('SELECT * FROM users WHERE id=$1', [req.session.user.id]);
  if (!(await bcrypt.compare(String(req.body.current || ''), u.password_hash))) throw new Error('Current password is wrong.');
  if (String(req.body.password || '').length < 10) throw new Error('New password must be at least 10 characters.');
  await q('UPDATE users SET password_hash=$2 WHERE id=$1', [u.id, await bcrypt.hash(req.body.password, 12)]);
  return 'Password changed.';
}));

// ---------- backups ----------
const backup = require('../backup');
const fs = require('fs');
const restoreUpload = multer({ dest: backup.BACKUP_DIR, limits: { fileSize: 4 * 1024 * 1024 * 1024 } });
const callbackUrl = req => ((process.env.PUBLIC_URL || (req.protocol + '://' + req.get('host'))).replace(/\/$/, '')) + '/admin/backup/google/callback';
router.get('/backup', requireRole('admin'), h(async (req, res) => {
  const c = await backup.driveCreds();
  let local = null;
  try { const st = fs.statSync(backup.LATEST()); local = { size: st.size, at: st.mtime }; } catch {}
  res.render('admin/backup', { title: 'Backup', local, drive: { hasClient: !!(c.id && c.secret), connected: !!c.refresh, fileId: c.fileId }, callback: callbackUrl(req), busy: backup.isBusy() });
}));
router.post('/backup/settings', requireRole('admin'), act(async (req) => {
  const b = req.body;
  if (['off', 'hourly', '6h', 'daily'].includes(b.backup_schedule)) await setSetting('backup_schedule', b.backup_schedule);
  if (b.gdrive_client_id !== undefined && b.gdrive_client_id.trim()) await setSetting('gdrive_client_id', b.gdrive_client_id.trim().slice(0, 200));
  if (b.gdrive_client_secret && b.gdrive_client_secret.trim()) await setSetting('gdrive_client_secret', b.gdrive_client_secret.trim().slice(0, 200));
  await log(req.session.user.name, 'Updated backup settings');
  return 'Backup settings saved.';
}, '/admin/backup'));
router.post('/backup/now', requireRole('admin'), act(async () => {
  const r = await backup.createBackup();
  return `Backup done: ${(r.size / 1048576).toFixed(1)} MB` + (r.drive ? (String(r.drive).startsWith('failed') ? '. Google Drive ' + r.drive : ', uploaded to Google Drive.') : '. Connect Google Drive to keep a copy off this server.');
}, '/admin/backup'));
router.get('/backup/download', requireRole('admin'), (req, res) => {
  if (!fs.existsSync(backup.LATEST())) { flash(req, 'err', 'No backup yet. Press Back up now first.'); return res.redirect('/admin/backup'); }
  res.download(backup.LATEST(), backup.FILE_NAME);
});
router.get('/backup/google/connect', requireRole('admin'), h(async (req, res) => {
  const c = await backup.driveCreds();
  if (!c.id || !c.secret) { flash(req, 'err', 'Add your Google client ID and secret first (steps on this page).'); return res.redirect('/admin/backup'); }
  req.session.gstate = crypto.randomBytes(16).toString('hex');
  req.session.save(() => res.redirect(backup.authUrl(c.id, callbackUrl(req), req.session.gstate)));
}));
router.get('/backup/google/callback', requireRole('admin'), h(async (req, res) => {
  try {
    if (!req.query.code || req.query.state !== req.session.gstate) throw new Error(req.query.error ? 'Google said: ' + req.query.error : 'The sign-in did not match. Try again.');
    await backup.exchangeCode(String(req.query.code), callbackUrl(req));
    await log(req.session.user.name, 'Connected Google Drive for backups');
    flash(req, 'ok', 'Google Drive connected. Press Back up now to send the first copy.');
  } catch (e) { flash(req, 'err', e.message); }
  delete req.session.gstate;
  res.redirect('/admin/backup');
}));
router.post('/backup/google/disconnect', requireRole('admin'), act(async (req) => {
  await setSetting('gdrive_refresh_token', ''); await setSetting('gdrive_file_id', '');
  await log(req.session.user.name, 'Disconnected Google Drive backups');
  return 'Google Drive disconnected. The file already on Drive stays there.';
}, '/admin/backup'));
const afterRestore = (req, res, r) => {
  req.session.regenerate(() => {
    req.session.flash = { type: 'ok', msg: `Restored ${r.rows} records from the backup made ${new Date(r.created_at).toLocaleString('en-GB')}. Sign in with an account from that backup.` };
    req.session.save(() => res.redirect('/admin/login'));
  });
};
router.post('/backup/restore', requireRole('admin'), restoreUpload.single('file'), h(async (req, res) => {
  try {
    if (String(req.body.confirm || '').trim().toUpperCase() !== 'RESTORE') throw new Error('Type RESTORE in the box to confirm.');
    if (!req.file) throw new Error('Choose the backup file first.');
    const r = await backup.restoreBackup(req.file.path, req.session.user.name);
    fs.promises.unlink(req.file.path).catch(() => {});
    afterRestore(req, res, r);
  } catch (e) {
    if (req.file) fs.promises.unlink(req.file.path).catch(() => {});
    flash(req, 'err', 'Restore failed: ' + e.message); res.redirect('/admin/backup');
  }
}));
router.post('/backup/restore-drive', requireRole('admin'), h(async (req, res) => {
  try {
    if (String(req.body.confirm || '').trim().toUpperCase() !== 'RESTORE') throw new Error('Type RESTORE in the box to confirm.');
    const dest = require('path').join(backup.BACKUP_DIR, 'from-drive.tar.gz');
    await fs.promises.mkdir(backup.BACKUP_DIR, { recursive: true });
    await backup.downloadFromDrive(dest);
    const r = await backup.restoreBackup(dest, req.session.user.name);
    afterRestore(req, res, r);
  } catch (e) { flash(req, 'err', 'Restore failed: ' + e.message); res.redirect('/admin/backup'); }
}));

// ---------- settings ----------
router.get('/settings', requireRole('admin'), (req, res) => res.render('admin/settings', { title: 'Settings', model: ai.MODEL() }));
router.post('/settings', requireRole('admin'), act(async (req) => {
  const b = req.body;
  for (const k of ['site_name', 'tagline', 'contact_email', 'ga_id', 'n8n_publish_webhook', 'monthly_revenue_target', 'currency', 'auto_draft_limit', 'auto_run_minutes']) {
    if (b[k] !== undefined) await setSetting(k, String(b[k]).trim().slice(0, 300));
  }
  if (b.ga_id && !/^G-[A-Z0-9]{6,12}$/.test(b.ga_id.trim())) throw new Error('Google Analytics ID should look like G-XXXXXXXXXX. Other settings were saved.');
  if (b.n8n_publish_webhook && !/^https?:\/\//.test(b.n8n_publish_webhook.trim())) throw new Error('The n8n webhook must be a full URL.');
  const { hex } = require('../theme');
  if (b.nav_bg !== undefined) await setSetting('nav_bg', hex(b.nav_bg, '#ffffff'));
  if (b.nav_accent !== undefined) await setSetting('nav_accent', hex(b.nav_accent, '#d7193a'));
  if (b.football_data_token && b.football_data_token.trim()) await setSetting('football_data_token', b.football_data_token.trim().slice(0, 100));
  if (b.sports_competitions !== undefined) await setSetting('sports_competitions', String(b.sports_competitions).toUpperCase().replace(/[^A-Z0-9,]/g, '').slice(0, 100) || 'PL,CL,PD,SA,BL1,FL1');
  if (b.highlight_channels !== undefined) await setSetting('highlight_channels', String(b.highlight_channels).split(/[\s,]+/).filter(c => /^UC[\w-]{22}$/.test(c)).join(' '));
  await setSetting('auto_pipeline', b.auto_pipeline === 'on' ? 'true' : 'false');
  await setSetting('ai_autopublish', b.ai_autopublish === 'on' ? 'on' : 'off');
  await log(req.session.user.name, 'Updated settings' + (b.auto_pipeline === 'on' ? ' (Chief AI auto-run on)' : '') + (b.ai_autopublish === 'on' ? ' (AI may publish non-sensitive stories)' : ''));
  return 'Settings saved.';
}));

module.exports = router;
