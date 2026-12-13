// Finds a photo for a story: first from the RSS item itself, then from the source page's og:image.
const { many, q, log } = require('./db');

const okUrl = u => typeof u === 'string' && /^https?:\/\//i.test(u.trim()) && u.length < 2000;
const pick = v => (Array.isArray(v) ? v[0] : v);
const attr = (x, k) => x && (x.$ ? x.$[k] : x[k]);

// rss-parser item -> image URL or null.
function fromFeedItem(it) {
  const cands = [];
  if (it.enclosure && (!it.enclosure.type || /^image\//i.test(it.enclosure.type))) cands.push(it.enclosure.url);
  for (const key of ['mediaContent', 'mediaThumbnail', 'mediaGroup']) {
    const list = [].concat(it[key] || []);
    for (const m of list) {
      if (key === 'mediaGroup') {
        for (const c of [].concat((m && m['media:content']) || [])) if (!attr(c, 'medium') || attr(c, 'medium') === 'image') cands.push(attr(c, 'url'));
        for (const t of [].concat((m && m['media:thumbnail']) || [])) cands.push(attr(t, 'url'));
      } else if (!attr(m, 'medium') || attr(m, 'medium') === 'image' || /\.(jpe?g|png|webp|gif)(\?|$)/i.test(attr(m, 'url') || '')) {
        cands.push(attr(m, 'url'));
      }
    }
  }
  if (it.itunes && it.itunes.image) cands.push(it.itunes.image);
  if (it.image) cands.push(typeof it.image === 'string' ? it.image : pick(it.image.url));
  const html = it.contentEncoded || it['content:encoded'] || it.content || '';
  const m = /<img[^>]+src=["']([^"']+)["']/i.exec(html);
  if (m) cands.push(m[1].replace(/&amp;/g, '&'));
  return cands.map(pick).find(okUrl) || null;
}

// Reads the source page and returns its og:image / twitter:image, or null.
async function fromPage(url) {
  if (!okUrl(url)) return null;
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 15000);
    const r = await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'User-Agent': 'Mozilla/5.0 (compatible; NewsDesk24/1.0)', Accept: 'text/html' } });
    clearTimeout(t);
    if (!r.ok || !/html/i.test(r.headers.get('content-type') || '')) return null;
    const html = (await r.text()).slice(0, 400000);
    const re = /<meta\s+[^>]*(?:property|name)=["'](og:image(?::secure_url)?|twitter:image(?::src)?)["'][^>]*>/gi;
    let m;
    while ((m = re.exec(html))) {
      const c = /content=["']([^"']+)["']/i.exec(m[0]);
      if (c) {
        const abs = new URL(c[1].replace(/&amp;/g, '&'), r.url || url).href;
        if (okUrl(abs)) return abs;
      }
    }
    // Some sites put content before property.
    const alt = /<meta\s+content=["']([^"']+)["'][^>]*(?:property|name)=["']og:image["']/i.exec(html);
    if (alt) { const abs = new URL(alt[1].replace(/&amp;/g, '&'), r.url || url).href; if (okUrl(abs)) return abs; }
  } catch (e) { /* best effort */ }
  return null;
}

// Gives every story without a photo one from its first source, if the source page has one.
let busy = false;
async function backfill(limit = 40) {
  if (busy) return 0; busy = true;
  let fixed = 0;
  try {
    const rows = await many(`SELECT a.id, fi.image_url AS feed_img,
        (SELECT s.url FROM sources s WHERE s.article_id=a.id ORDER BY s.id LIMIT 1) AS src
      FROM articles a LEFT JOIN feed_items fi ON fi.article_id=a.id
      WHERE (a.image_url IS NULL OR a.image_url='') AND a.status <> 'rejected'
      ORDER BY a.published_at DESC NULLS LAST, a.id DESC LIMIT $1`, [limit]);
    for (const r of rows) {
      const img = r.feed_img || await fromPage(r.src);
      if (img) { await q('UPDATE articles SET image_url=$2 WHERE id=$1 AND (image_url IS NULL OR image_url=\'\')', [r.id, img]); fixed++; }
    }
    if (fixed) await log('News AI', `Found photos for ${fixed} stor${fixed === 1 ? 'y' : 'ies'} from their sources`);
  } finally { busy = false; }
  return fixed;
}

module.exports = { fromFeedItem, fromPage, backfill };
