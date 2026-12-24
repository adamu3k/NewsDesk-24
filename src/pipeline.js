// The story pipeline and editorial safeguards.
// draft -> edit -> fact -> seo -> review -> published
// AI departments can move a story up to "review". Only a human editor or admin can publish.

const { q, one, many, log, settings } = require('./db');
const ai = require('./ai');

const STAGES = ['draft', 'edit', 'fact', 'seo', 'review'];
const STAGE_LABEL = { draft: 'Draft (News AI)', edit: 'Editing (Editor AI)', fact: 'Fact check', seo: 'SEO', review: 'Human approval', published: 'Published', rejected: 'Rejected' };
const NEXT = { draft: 'edit', edit: 'fact', fact: 'seo', seo: 'review' };
const SENSITIVE_WORDS = /\b(elections?|vote|voting|ballot|parliament|minister|president|mp|court|judge|police|arrest(ed)?|charged|murder|killed|died|death|dead|fatal|accident|crash|fire|flood|disaster|outbreak|disease|cholera|malaria|covid|hospital|church|mosque|ethnic|tribal|fraud|corruption|bribe|scandal|allegation|alleged|accused|suspect|rape|abuse|child|minor|suicide)\b/i;

function slugify(s) {
  return String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').split('-').slice(0, 10).join('-') || 'story';
}
async function uniqueSlug(base, exceptId = 0) {
  let slug = slugify(base), n = 1;
  while (await one('SELECT 1 FROM articles WHERE slug=$1 AND id<>$2', [slug, exceptId])) slug = slugify(base) + '-' + (++n);
  return slug;
}

async function getArticle(id) {
  return one(`SELECT a.*, c.name AS category_name, c.slug AS category_slug FROM articles a
              LEFT JOIN categories c ON c.id=a.category_id WHERE a.id=$1`, [id]);
}
const getSources = id => many('SELECT * FROM sources WHERE article_id=$1 ORDER BY id', [id]);
const getApprovals = id => many('SELECT ap.*, u.name FROM approvals ap JOIN users u ON u.id=ap.user_id WHERE article_id=$1 ORDER BY ap.created_at', [id]);

function detectSensitive(a) {
  if (a.category_slug === 'politics') return 'Politics story';
  const m = (a.title + ' ' + a.dek + ' ' + a.body).match(SENSITIVE_WORDS);
  return m ? 'Mentions "' + m[0].toLowerCase() + '"' : null;
}
// One source is enough for every story (owner's choice, Dec 2026).
const requiredSources = () => 1;
const requiredApprovals = a => (a.sensitive ? 2 : 1);

// Everything that blocks publication, in plain words. Empty list = ready.
async function blockers(a, sources, approvals) {
  sources = sources || await getSources(a.id);
  const out = [];
  if (a.status !== 'review') out.push('Story is not at the human approval stage yet.');
  if (sources.length < requiredSources(a)) out.push(`Needs ${requiredSources(a)} source${requiredSources(a) > 1 ? 's' : ''} (has ${sources.length}).`);
  if (!a.facts_verified_by) out.push('An editor must tick "I have checked every claim" after reading the fact-check report.');
  if (/\[NEEDS CONFIRMATION\]/i.test(a.body)) out.push('Body still contains [NEEDS CONFIRMATION] markers.');
  const high = (a.fact_report?.risks || []).filter(r => r.severity === 'high');
  if (high.length && !a.facts_verified_by) out.push('Fact Checker flagged high risks: ' + high.map(r => r.type).join(', ') + '.');
  return out;
}

async function setStatus(id, status, dept, msg) {
  await q('UPDATE articles SET status=$2, updated_at=now() WHERE id=$1', [id, status]);
  if (msg) await log(dept, msg, id);
}

// Move one stage forward, enforcing the gates.
async function advance(id, actor) {
  const a = await getArticle(id);
  if (!a || !NEXT[a.status]) throw new Error('This story cannot move forward from here.');
  if (a.status === 'fact') {
    const src = await getSources(id);
    if (src.length < requiredSources(a)) throw new Error(`Fact check gate: needs ${requiredSources(a)} source(s), has ${src.length}.`);
  }
  await setStatus(id, NEXT[a.status], actor, `Moved "${a.title}" to ${STAGE_LABEL[NEXT[a.status]]}`);
}

// Run the AI department for the story's current stage, then move it on.
async function runStage(id, actor = 'Chief AI Administrator') {
  let a = await getArticle(id);
  if (!a) throw new Error('Story not found');
  if (a.status === 'draft') {
    await log('News AI', `Draft ready: "${a.title}"`, id);
  } else if (a.status === 'edit') {
    const r = await ai.editStory(a);
    // Never let a cut-off answer shorten the story: keep the original body then.
    if (r._truncated || !r.body || r.body.length < a.body.length * 0.6) r.body = a.body;
    await q('UPDATE articles SET title=$2, dek=$3, body=$4, editor_notes=$5, ai_assisted=true, updated_at=now() WHERE id=$1',
      [id, r.title || a.title, r.dek || a.dek, r.body || a.body, r.notes || '']);
    await log('Editor AI', `Edited "${r.title || a.title}"`, id);
  } else if (a.status === 'fact') {
    const src = await getSources(id);
    const r = await ai.factCheck(a, src);
    const local = detectSensitive(a);
    const sensitive = a.sensitive || !!r.sensitive || !!local;
    const reason = a.sensitive_reason || r.sensitive_reason || local || null;
    await q('UPDATE articles SET fact_report=$2, sensitive=$3, sensitive_reason=$4, facts_verified_by=NULL, updated_at=now() WHERE id=$1',
      [id, r, sensitive, sensitive ? reason : null]);
    await log('Fact Checker AI', `Checked ${r.claims?.length || 0} claims in "${a.title}"` + (sensitive ? ` and flagged it SENSITIVE (${reason})` : ''), id);
    a = await getArticle(id);
    if (src.length < requiredSources(a)) {
      const msg = `Held at fact check: needs ${requiredSources(a)} sources, has ${src.length}. Add sources, then run again.`;
      await log('Fact Checker AI', msg, id);
      return msg;
    }
  } else if (a.status === 'seo') {
    const r = await ai.seo(a);
    const slug = r.slug ? await uniqueSlug(r.slug, id) : a.slug;
    await q('UPDATE articles SET seo_title=$2, seo_description=$3, tags=$4, slug=$5, updated_at=now() WHERE id=$1',
      [id, r.seo_title, r.seo_description, (r.tags || []).slice(0, 8), slug]);
    await log('SEO AI', `Added search title, description and tags to "${a.title}"`, id);
  } else {
    throw new Error('No AI step for this stage.');
  }
  await advance(id, actor);
  const after = await getArticle(id);
  if (after.status === 'review') await tryAiPublish(after);
  return null;
}

// Why the Chief AI may NOT publish a story on its own. Empty list = it may.
async function aiPublishBlockers(a, sources) {
  sources = sources || await getSources(a.id);
  const fr = a.fact_report || {};
  const out = [];
  if (a.sensitive) out.push('sensitive story (' + (a.sensitive_reason || 'flagged') + ')');
  if (!a.fact_report) out.push('no fact-check report');
  if (sources.length < 1) out.push('no source');
  if ((fr.risks || []).some(r => r.severity === 'high')) out.push('high-risk issue flagged');
  if ((fr.claims || []).some(c => c.status === 'unsupported')) out.push('unsupported claim');
  if (/\[NEEDS CONFIRMATION\]/i.test(a.body)) out.push('[NEEDS CONFIRMATION] left in the text');
  if (a.sponsored_label) out.push('sponsored content');
  if (!a.category_id) out.push('no section');
  return out;
}

// The Editor AI marks facts it could not confirm with [NEEDS CONFIRMATION].
// Before the Chief AI publishes, it takes out the sentences with those marks,
// so unconfirmed claims never go live. If too much would be lost, a person decides.
function dropUnconfirmed(body) {
  const MARK = /\[NEEDS CONFIRMATION\]/i;
  const out = body.split(/\n/).map(line => {
    if (!MARK.test(line)) return line;
    const kept = line.split(/(?<=[.!?])\s+/).filter(sen => !MARK.test(sen)).join(' ');
    return kept;
  }).join('\n').replace(/\n{3,}/g, '\n\n').trim();
  return out;
}

async function tryAiPublish(a) {
  const s = await settings();
  if (s.ai_autopublish !== 'on') return false;
  if (/\[NEEDS CONFIRMATION\]/i.test(a.body || '')) {
    const clean = dropUnconfirmed(a.body);
    if (clean.length >= 400 && clean.length >= a.body.length * 0.6) {
      await q('UPDATE articles SET body=$2, updated_at=now() WHERE id=$1', [a.id, clean]);
      await log('Chief AI Administrator', `Removed unconfirmed sentences from "${a.title}" before publishing`, a.id);
      a = await getArticle(a.id);
    }
  }
  const b = await aiPublishBlockers(a);
  if (b.length) { await log('Chief AI Administrator', `Left "${a.title}" for a human: ` + b.join(', '), a.id); return false; }
  await q('UPDATE articles SET ai_published=true WHERE id=$1', [a.id]);
  await publish(a.id, { name: 'Chief AI Administrator' });
  return true;
}

async function approve(id, user) {
  if (!['admin', 'editor'].includes(user.role)) throw new Error('Only editors and admins can approve stories.');
  const a = await getArticle(id);
  const src = await getSources(id);
  const b = await blockers(a, src);
  if (b.length) throw new Error('Cannot approve yet: ' + b.join(' '));
  if (a.sensitive && a.author_id === user.id) throw new Error('Sensitive story: the author cannot approve their own story.');
  await q('INSERT INTO approvals (article_id, user_id) VALUES ($1,$2) ON CONFLICT DO NOTHING', [id, user.id]);
  const approvals = await getApprovals(id);
  await log(user.name, `Approved "${a.title}" (${approvals.length} of ${requiredApprovals(a)})`, id);
  if (approvals.length >= requiredApprovals(a)) await publish(id, user);
  return approvals.length >= requiredApprovals(a);
}

async function publish(id, user) {
  await q(`UPDATE articles SET status='published', published_at=COALESCE(published_at, now()), updated_at=now() WHERE id=$1`, [id]);
  const a = await getArticle(id);
  await log(user.name, `Published "${a.title}"`, id);
  // Social Media AI + n8n distribution, best effort, never blocks publishing.
  setImmediate(async () => {
    const s = await settings();
    const url = (process.env.PUBLIC_URL || '').replace(/\/$/, '') + '/article/' + a.slug;
    let posts = null;
    try {
      if (ai.isConfigured()) {
        posts = await ai.social(a, url);
        await q('UPDATE articles SET social_posts=$2 WHERE id=$1', [id, posts]);
        await log('Social Media AI', `Wrote posts for Facebook, X, WhatsApp, TikTok and Instagram for "${a.title}"`, id);
      }
      if (s.n8n_publish_webhook) {
        const r = await fetch(s.n8n_publish_webhook, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ event: 'article.published', id: a.id, title: a.title, dek: a.dek, url, category: a.category_slug, image_url: a.image_url, tags: a.tags, social_posts: posts, published_at: a.published_at }),
          signal: AbortSignal.timeout(15000),
        });
        await log('Social Media AI', `Sent "${a.title}" to n8n for distribution (HTTP ${r.status})`, id);
      }
    } catch (e) { await log('Social Media AI', 'Distribution problem: ' + e.message, id); }
  });
}

async function createArticle({ title, dek = '', body = '', category_id = null, author_id = null, ai_assisted = false, tags = [], status = 'draft' }) {
  const slug = await uniqueSlug(title);
  const r = await one(`INSERT INTO articles (slug, title, dek, body, category_id, author_id, ai_assisted, tags, status)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [slug, title, dek, body, category_id, author_id, ai_assisted, tags, status]);
  // Flag sensitive topics from the very first text, so a later rewrite can't hide them.
  const reason = detectSensitive(await getArticle(r.id));
  if (reason) await q('UPDATE articles SET sensitive=true, sensitive_reason=$2 WHERE id=$1', [r.id, reason]);
  return r.id;
}

// News AI drafting from an RSS item (used by the feeds page and auto-run).
async function draftFromFeedItem(itemId, actor = 'News AI') {
  const it = await one(`SELECT fi.*, f.category_id, c.name AS category_name FROM feed_items fi
    JOIN feeds f ON f.id=fi.feed_id LEFT JOIN categories c ON c.id=f.category_id WHERE fi.id=$1`, [itemId]);
  if (!it) throw new Error('Feed item not found');
  if (it.article_id) return it.article_id;
  const d = await ai.draftStory({ title: it.title, summary: it.summary, link: it.link, category: it.category_name });
  const id = await createArticle({ title: d.title || it.title, dek: d.dek || '', body: d.body || '', category_id: it.category_id, ai_assisted: true, tags: d.tags || [] });
  if (it.link) await q('INSERT INTO sources (article_id, url, title, added_by) VALUES ($1,$2,$3,$4)', [id, it.link, it.title, 'News AI']);
  const img = it.image_url || await require('./images').fromPage(it.link);
  if (img) await q('UPDATE articles SET image_url=$2 WHERE id=$1', [id, img]);
  await q('UPDATE feed_items SET article_id=$2 WHERE id=$1', [itemId, id]);
  await log(actor, `Drafted "${d.title || it.title}" from a feed item`, id);
  return id;
}

module.exports = { dropUnconfirmed, aiPublishBlockers, tryAiPublish, STAGES, STAGE_LABEL, NEXT, slugify, uniqueSlug, getArticle, getSources, getApprovals, detectSensitive, requiredSources, requiredApprovals, blockers, advance, runStage, approve, publish, createArticle, draftFromFeedItem, setStatus };
