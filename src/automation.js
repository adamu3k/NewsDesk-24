// Feed ingest and the Chief AI auto-run. Auto-run never publishes: it stops at "Human approval".
const Parser = require('rss-parser');
const cron = require('node-cron');
const { q, one, many, log, settings } = require('./db');
const pipeline = require('./pipeline');
const ai = require('./ai');
const images = require('./images');

const parser = new Parser({
  timeout: 20000,
  headers: { 'User-Agent': 'NewsDesk24/1.0 (+feed reader)' },
  customFields: { item: [['media:content', 'mediaContent', { keepArray: true }], ['media:thumbnail', 'mediaThumbnail', { keepArray: true }], ['media:group', 'mediaGroup', { keepArray: true }], ['content:encoded', 'contentEncoded'], 'image'] },
});

async function fetchFeed(feed) {
  try {
    const f = await parser.parseURL(feed.url);
    let added = 0;
    for (const it of (f.items || []).slice(0, 30)) {
      const guid = String(it.guid || it.link || it.title).slice(0, 500);
      const summary = (it.contentSnippet || it.summary || '').replace(/\s+/g, ' ').slice(0, 1500);
      const img = images.fromFeedItem(it);
      const r = await q(`INSERT INTO feed_items (feed_id, guid, title, link, summary, published_at, image_url)
        VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (guid) DO UPDATE SET image_url=COALESCE(feed_items.image_url, EXCLUDED.image_url) RETURNING (xmax = 0) AS inserted`,
        [feed.id, guid, (it.title || '(untitled)').slice(0, 300), it.link || null, summary, it.isoDate ? new Date(it.isoDate) : null, img]);
      if (r.rows[0] && r.rows[0].inserted) added++;
    }
    await q('UPDATE feeds SET last_fetched_at=now(), last_error=NULL WHERE id=$1', [feed.id]);
    return added;
  } catch (e) {
    await q('UPDATE feeds SET last_fetched_at=now(), last_error=$2 WHERE id=$1', [feed.id, e.message.slice(0, 300)]);
    return 0;
  }
}

async function fetchAllFeeds() {
  const feeds = await many('SELECT * FROM feeds WHERE active');
  let total = 0;
  for (const f of feeds) total += await fetchFeed(f);
  if (feeds.length) await log('News AI', `Scanned ${feeds.length} feed${feeds.length > 1 ? 's' : ''}, found ${total} new item${total === 1 ? '' : 's'}`);
  return total;
}

let running = false;
async function autoRun({ force = false } = {}) {
  if (running) return 'Already running';
  const s = await settings(true);
  if (!force && s.auto_pipeline !== 'true') return 'Auto-run is off';
  const st = await ai.status(); if (!st.ok) { await log('Chief AI Administrator', 'Auto-run skipped: ' + st.msg); return 'AI offline'; }
  running = true;
  try {
    await log('Chief AI Administrator', 'Started a news cycle');
    // First, quick and AI-free: publish waiting everyday stories.
    // Stories already waiting at Human approval: let the Chief AI publish the
    // everyday ones (if allowed in Settings). Each story is checked once.
    if (s.ai_autopublish === 'on') {
      const waitingNew = await many(`SELECT id FROM articles WHERE status='review' AND NOT ai_checked AND created_at > now() - interval '3 days' ORDER BY created_at DESC LIMIT 20`);
      for (const w of waitingNew) {
        await q('UPDATE articles SET ai_checked=true WHERE id=$1', [w.id]);
        try { await pipeline.tryAiPublish(await pipeline.getArticle(w.id)); } catch (e) { await log('Chief AI Administrator', 'Publish check failed: ' + e.message, w.id); }
      }
    }
    await fetchAllFeeds();
    const limit = Math.max(0, parseInt(s.auto_draft_limit, 10) || 0);
    const fresh = await many(`SELECT id FROM feed_items WHERE article_id IS NULL AND created_at > now() - interval '2 days'
      ORDER BY published_at DESC NULLS LAST LIMIT $1`, [limit]);
    for (const it of fresh) { try { await pipeline.draftFromFeedItem(it.id); } catch (e) { await log('News AI', 'Draft failed: ' + e.message); } }
    // Newest stories first, so fresh news reaches the site before stale drafts.
    const work = await many(`SELECT id FROM articles WHERE status IN ('draft','edit','fact','seo') AND created_at > now() - interval '3 days' ORDER BY created_at DESC LIMIT 8`);
    for (const w of work) {
      // Carry each story as far as it can go in one cycle; it always stops at Human approval.
      for (let step = 0; step < 4; step++) {
        try {
          const held = await pipeline.runStage(w.id);
          const now = await one('SELECT status FROM articles WHERE id=$1', [w.id]);
          if (held || !now || now.status === 'review') break;
        } catch (e) { await log('Chief AI Administrator', 'Step failed: ' + e.message, w.id); break; }
      }
    }
    try { await images.backfill(); } catch (e) { await log('News AI', 'Photo search problem: ' + e.message); }
    const waiting = await one(`SELECT count(*)::int n FROM articles WHERE status='review'`);
    await log('Chief AI Administrator', `Cycle finished. ${waiting.n} stor${waiting.n === 1 ? 'y waits' : 'ies wait'} for human approval`);
    return 'Done';
  } finally { running = false; }
}

function start() {
  const every = Math.max(10, parseInt(process.env.AUTO_RUN_MINUTES, 10) || 30);
  cron.schedule(`*/${Math.min(every, 59)} * * * *`, () => autoRun().catch(e => console.error('autoRun', e)));
  console.log(`Chief AI auto-run checks every ${Math.min(every, 59)} minutes (only acts when switched on in Settings)`);
}

module.exports = { fetchFeed, fetchAllFeeds, autoRun, start, isRunning: () => running };
