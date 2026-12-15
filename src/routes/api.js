// Machine API for n8n and other automations. Every call needs header: x-api-key: <N8N_API_KEY>
const express = require('express');
const crypto = require('crypto');
const { q, one, many, log } = require('../db');
const pipeline = require('../pipeline');
const ai = require('../ai');
const router = express.Router();

router.use((req, res, next) => {
  const key = process.env.N8N_API_KEY || '';
  const got = String(req.get('x-api-key') || '');
  if (key.length < 16) return res.status(503).json({ error: 'API disabled: set N8N_API_KEY (16+ characters)' });
  const a = Buffer.from(got), b = Buffer.from(key);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(401).json({ error: 'Invalid API key' });
  next();
});

// Send a tip or wire item into the pipeline. Body: {title, summary?, body?, link?, category?, ai_draft?: true}
// The story always starts as a draft and still needs human approval to publish.
router.post('/drafts', async (req, res) => {
  const { title, summary = '', body = '', link = '', category = '', ai_draft = false } = req.body || {};
  if (!title) return res.status(400).json({ error: 'title is required' });
  const cat = category ? await one('SELECT id, name FROM categories WHERE slug=$1 OR lower(name)=lower($1)', [category]) : null;
  let draft = { title, dek: summary, body, tags: [] };
  if (ai_draft && ai.isConfigured()) draft = await ai.draftStory({ title, summary: summary || body, link, category: cat?.name });
  const id = await pipeline.createArticle({ title: draft.title || title, dek: draft.dek || '', body: draft.body || '', category_id: cat?.id || null, ai_assisted: !!ai_draft, tags: draft.tags || [] });
  if (/^https:\/\/(www\.)?(youtube\.com|youtu\.be)\//.test(req.body.video_url || '')) await q('UPDATE articles SET video_url=$2 WHERE id=$1', [id, req.body.video_url]);
  if (/^https?:\/\//i.test(link)) await q('INSERT INTO sources (article_id, url, title, added_by) VALUES ($1,$2,$3,$4)', [id, link, title, 'n8n']);
  await log('News AI', `Received "${draft.title || title}" from n8n`, id);
  res.status(201).json({ id, status: 'draft' });
});

// Record advertising income, e.g. from an AdSense report workflow. Body: {source, amount, received_on?, note?}
router.post('/revenue', async (req, res) => {
  const { source, amount, received_on, note } = req.body || {};
  if (!['adsense', 'direct', 'sponsored', 'banner', 'video', 'other'].includes(source) || !(Number(amount) >= 0)) return res.status(400).json({ error: 'source and amount are required' });
  const r = await one('INSERT INTO revenue (source, amount, received_on, note) VALUES ($1,$2,COALESCE($3::date, CURRENT_DATE),$4) RETURNING id', [source, Number(amount), received_on || null, note || 'via n8n']);
  await log('Finance AI', `Recorded ${source} income of ${Number(amount).toFixed(2)} from n8n`);
  res.status(201).json({ id: r.id });
});

// Published stories, for distribution workflows. ?since=ISO date
router.get('/published', async (req, res) => {
  const since = req.query.since ? new Date(req.query.since) : new Date(Date.now() - 864e5);
  const base = (process.env.PUBLIC_URL || '').replace(/\/$/, '');
  const rows = await many(`SELECT a.id, a.title, a.dek, a.slug, a.image_url, a.tags, a.social_posts, a.published_at, c.slug AS category
    FROM articles a LEFT JOIN categories c ON c.id=a.category_id WHERE a.status='published' AND a.published_at > $1 ORDER BY a.published_at DESC LIMIT 100`, [since]);
  res.json(rows.map(r => ({ ...r, url: base + '/article/' + r.slug })));
});

router.get('/stats', async (req, res) => {
  const v = await one(`SELECT COALESCE(sum(count),0)::int n FROM views_hourly WHERE hour >= date_trunc('day', now())`);
  const p = await one(`SELECT count(*)::int n FROM articles WHERE status='review'`);
  res.json({ views_today: v.n, awaiting_approval: p.n });
});

module.exports = router;
