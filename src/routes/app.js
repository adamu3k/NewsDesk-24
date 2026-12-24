// NewsDesk 24 phone app (installable web app for Android).
// Mounted under /admin/app, behind the admin sign-in and CSRF check.
const express = require('express');
const { q, one, many, log, settings } = require('../db');
const pipeline = require('../pipeline');
const automation = require('../automation');
const ai = require('../ai');
const router = express.Router();

const h = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const int = v => parseInt(v, 10) || 0;
const canEdit = req => ['admin', 'editor'].includes(req.session.user?.role);
const fail = (res, msg, code = 400) => res.status(code).json({ ok: false, error: msg });

// ---------- the app shell ----------
router.get('/', (req, res) => res.render('admin/app', { title: 'NewsDesk app' }));

// ---------- service checks (cached 60 s) ----------
const SERVICES = () => (process.env.MONITOR_URLS || [
  'Website|' + (process.env.PUBLIC_URL || 'https://news24.zenaamegagames.online').replace(/\/$/, '') + '/robots.txt',
  'n8n|https://n8n.zenaamegagames.online/healthz',
  'Postiz|https://postiz.zenaamegagames.online/',
  'NocoDB|https://nocodb.zenaamegagames.online/api/v1/health',
  'Coolify|https://cool.adamun8n.online/api/health',
  'MinIO|https://minio.zenaamegagames.online/minio/health/live',
].join(',')).split(',').map(s => { const [name, url] = s.split('|'); return { name: name.trim(), url: (url || '').trim() }; }).filter(s => s.url);

let svcCache = null, svcAt = 0;
async function services() {
  if (svcCache && Date.now() - svcAt < 60000) return svcCache;
  svcCache = await Promise.all(SERVICES().map(async s => {
    const t = Date.now();
    try {
      const r = await fetch(s.url, { redirect: 'manual', signal: AbortSignal.timeout(6000) });
      const up = r.status < 500;
      return { name: s.name, up, status: r.status, ms: Date.now() - t };
    } catch (e) {
      return { name: s.name, up: false, status: 0, ms: Date.now() - t, error: e.cause?.code || e.name };
    }
  }));
  svcAt = Date.now();
  return svcCache;
}

const ERR = `(message ILIKE '%failed%' OR message ILIKE '%error%' OR message ILIKE '%can''t reach%' OR message ILIKE '%unreadable%' OR message ILIKE '%skipped%' OR message ILIKE '%offline%')`;

// ---------- status ----------
router.get('/api/status', h(async (req, res) => {
  const s = await settings();
  const t0 = Date.now();
  const st = await ai.status();
  const counts = Object.fromEntries((await many(`SELECT status, count(*)::int n FROM articles GROUP BY status`)).map(r => [r.status, r.n]));
  const day = await one(`SELECT
      count(*) FILTER (WHERE ${ERR})::int errors,
      count(*) FILTER (WHERE dept='Editor AI')::int edited,
      count(*) FILTER (WHERE dept='Fact Checker AI' AND message LIKE 'Checked%')::int checked,
      count(*) FILTER (WHERE message LIKE 'Published %')::int published,
      count(*) FILTER (WHERE dept='News AI' AND message LIKE 'Drafted%')::int drafted
    FROM activity WHERE at > now() - interval '24 hours'`);
  const lastStart = await one(`SELECT at FROM activity WHERE message='Started a news cycle' ORDER BY at DESC LIMIT 1`);
  const lastEnd = await one(`SELECT at, message FROM activity WHERE message LIKE 'Cycle finished%' ORDER BY at DESC LIMIT 1`);
  const lastOk = await one(`SELECT at, dept, message FROM activity WHERE dept IN ('Editor AI','Fact Checker AI','SEO AI','News AI') AND NOT ${ERR} ORDER BY at DESC LIMIT 1`);
  const errors = await many(`SELECT id, at, dept, message, article_id FROM activity WHERE ${ERR} ORDER BY at DESC LIMIT 15`);
  const aiPub = (await one(`SELECT count(*)::int n FROM articles WHERE status='published' AND ai_published AND reviewed_by IS NULL`)).n;
  const pubToday = (await one(`SELECT count(*)::int n FROM articles WHERE status='published' AND published_at >= date_trunc('day', now())`)).n;
  const views = (await one(`SELECT COALESCE(sum(count),0)::int n FROM views_hourly WHERE hour >= date_trunc('day', now())`)).n;
  res.json({
    ok: true, now: new Date(),
    user: req.session.user,
    ai: { ok: st.ok, label: st.ok ? st.label : null, msg: st.ok ? null : st.msg, checkMs: Date.now() - t0, url: ai.PROVIDER() === 'ollama' ? (process.env.OLLAMA_URL || '') : 'OpenAI' },
    pipeline: { running: automation.isRunning(), autoRun: s.auto_pipeline === 'true', autoPublish: s.ai_autopublish === 'on', counts, lastStart: automation.lastRun() || lastStart?.at || null, lastEnd: lastEnd || null, lastOk: lastOk || null },
    day, errors, aiPub, pubToday, views,
    services: await services(),
  });
}));

// ---------- approval queue ----------
router.get('/api/queue', h(async (req, res) => {
  const which = req.query.list === 'live' ? 'live' : 'review';
  const rows = which === 'review'
    ? await many(`SELECT a.id, a.title, a.dek, a.image_url, a.sensitive, a.sensitive_reason, a.created_at, a.updated_at, c.name AS section,
        (a.body ILIKE '%[NEEDS CONFIRMATION]%') AS marks,
        (SELECT count(*)::int FROM sources s WHERE s.article_id=a.id) AS sources,
        (SELECT count(*)::int FROM approvals ap WHERE ap.article_id=a.id) AS approvals
        FROM articles a LEFT JOIN categories c ON c.id=a.category_id
        WHERE a.status='review' ORDER BY a.created_at DESC LIMIT $1 OFFSET $2`, [40, int(req.query.offset)])
    : await many(`SELECT a.id, a.title, a.dek, a.image_url, a.slug, a.published_at, a.views, c.name AS section
        FROM articles a LEFT JOIN categories c ON c.id=a.category_id
        WHERE a.status='published' AND a.ai_published AND a.reviewed_by IS NULL ORDER BY a.published_at DESC LIMIT 40`);
  const total = (await one(which === 'review' ? `SELECT count(*)::int n FROM articles WHERE status='review'` : `SELECT count(*)::int n FROM articles WHERE status='published' AND ai_published AND reviewed_by IS NULL`)).n;
  res.json({ ok: true, list: which, total, items: rows.map(r => ({ ...r, needApprovals: r.sensitive ? 2 : 1 })) });
}));

router.get('/api/story/:id', h(async (req, res) => {
  const a = await pipeline.getArticle(int(req.params.id));
  if (!a) return fail(res, 'Story not found', 404);
  const sources = await pipeline.getSources(a.id);
  const approvals = await pipeline.getApprovals(a.id);
  const history = await many('SELECT at, dept, message FROM activity WHERE article_id=$1 ORDER BY at DESC LIMIT 12', [a.id]);
  const aiBlock = a.status === 'review' ? await pipeline.aiPublishBlockers(a, sources) : [];
  res.json({
    ok: true,
    story: {
      id: a.id, title: a.title, dek: a.dek, status: a.status, section: a.category_name, image_url: a.image_url, slug: a.slug,
      html: req.app.locals.md(a.body).replace(/\[NEEDS CONFIRMATION\]/gi, '<mark>[NEEDS CONFIRMATION]</mark>'),
      marks: /\[NEEDS CONFIRMATION\]/i.test(a.body || ''), sensitive: a.sensitive, sensitive_reason: a.sensitive_reason,
      fact: a.fact_report ? { summary: a.fact_report.summary, claims: (a.fact_report.claims || []).slice(0, 12), risks: (a.fact_report.risks || []).slice(0, 8) } : null,
      sources, approvals: approvals.map(x => x.name), needApprovals: pipeline.requiredApprovals(a), aiBlock, history,
      created_at: a.created_at, published_at: a.published_at,
    },
  });
}));

// ---------- actions ----------
// Approve from the phone: tapping Approve is the editor confirming they checked the story.
router.post('/api/story/:id/approve', h(async (req, res) => {
  if (!canEdit(req)) return fail(res, 'Only editors and admins can approve stories.', 403);
  const id = int(req.params.id);
  let a = await pipeline.getArticle(id);
  if (!a || a.status !== 'review') return fail(res, 'This story is not waiting for approval.');
  if (/\[NEEDS CONFIRMATION\]/i.test(a.body || '')) {
    if (!req.body.clean) return fail(res, 'This story still has [NEEDS CONFIRMATION] marks. Choose "Remove unconfirmed and approve", or edit it on the website.');
    const clean = pipeline.dropUnconfirmed(a.body);
    if (clean.length < 200) return fail(res, 'Removing the unconfirmed sentences would leave almost nothing. Edit this story on the website, or reject it.');
    await q('UPDATE articles SET body=$2, updated_at=now() WHERE id=$1', [id, clean]);
    await log(req.session.user.name, 'Removed unconfirmed sentences (phone app)', id);
  }
  await q('UPDATE articles SET facts_verified_by=$2 WHERE id=$1', [id, req.session.user.id]);
  try {
    const published = await pipeline.approve(id, req.session.user);
    res.json({ ok: true, published, message: published ? 'Approved and live on the website.' : 'Your approval is in. This sensitive story needs one more editor.' });
  } catch (e) { fail(res, e.message); }
}));

router.post('/api/story/:id/reject', h(async (req, res) => {
  if (!canEdit(req)) return fail(res, 'Only editors and admins can reject stories.', 403);
  await pipeline.setStatus(int(req.params.id), 'rejected', req.session.user.name, 'Rejected the story (phone app)');
  res.json({ ok: true, message: 'Rejected.' });
}));

router.post('/api/story/:id/reviewed', h(async (req, res) => {
  if (!canEdit(req)) return fail(res, 'Only editors and admins can do this.', 403);
  const id = int(req.params.id);
  await q('UPDATE articles SET reviewed_by=$2 WHERE id=$1', [id, req.session.user.id]);
  await log(req.session.user.name, 'Reviewed a story the AI published (phone app)', id);
  res.json({ ok: true, message: 'Marked as reviewed.' });
}));

router.post('/api/story/:id/unpublish', h(async (req, res) => {
  if (!canEdit(req)) return fail(res, 'Only editors and admins can do this.', 403);
  const id = int(req.params.id);
  await q(`UPDATE articles SET status='review', updated_at=now() WHERE id=$1`, [id]);
  await q('DELETE FROM approvals WHERE article_id=$1', [id]);
  await log(req.session.user.name, 'Unpublished the story (phone app)', id);
  res.json({ ok: true, message: 'Taken off the website. It is back at Human approval.' });
}));

router.post('/api/cycle', h(async (req, res) => {
  if (!canEdit(req)) return fail(res, 'Only editors and admins can do this.', 403);
  if (automation.isRunning()) return res.json({ ok: true, message: 'A news cycle is already running.' });
  automation.autoRun({ force: true }).catch(e => console.error('autoRun', e));
  res.json({ ok: true, message: 'News cycle started.' });
}));

router.get('/api/activity', h(async (req, res) => {
  const rows = await many('SELECT id, at, dept, message, article_id FROM activity ORDER BY at DESC LIMIT 60');
  res.json({ ok: true, items: rows.map(r => ({ ...r, error: /failed|error|can't reach|unreadable|skipped|offline/i.test(r.message) })) });
}));

router.use((err, req, res, next) => { console.error('app api', err); fail(res, 'Server error: ' + err.message, 500); });

module.exports = router;
