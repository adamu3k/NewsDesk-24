const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
  max: 10,
});

const q = (text, params) => pool.query(text, params);
const one = async (text, params) => (await pool.query(text, params)).rows[0] || null;
const many = async (text, params) => (await pool.query(text, params)).rows;

const CATEGORIES = [
  ['ghana', 'Ghana', 'Ghana news'],
  ['africa', 'Africa', 'African news'],
  ['world', 'World', 'International news'],
  ['politics', 'Politics', 'Politics'],
  ['business', 'Business', 'Business'],
  ['sports', 'Sports', 'Sports'],
  ['entertainment', 'Entertainment', 'Entertainment'],
  ['technology', 'Technology', 'Technology'],
  ['videos', 'Videos', 'Videos and interviews'],
];

const DEFAULT_SETTINGS = {
  site_name: process.env.SITE_NAME || 'NewsDesk 24',
  tagline: process.env.SITE_TAGLINE || 'Your trusted source for news, 24/7',
  contact_email: process.env.CONTACT_EMAIL || '',
  ga_id: process.env.GA_MEASUREMENT_ID || '',
  adsense_client: process.env.ADSENSE_CLIENT || '',
  adsense_slot_home: '',
  adsense_slot_article: '',
  auto_pipeline: 'false',
  auto_draft_limit: '3',
  ai_autopublish: 'off',
  n8n_publish_webhook: process.env.N8N_PUBLISH_WEBHOOK || '',
  monthly_revenue_target: '40000',
  currency: process.env.CURRENCY || 'GH₵',
  auto_run_minutes: process.env.AUTO_RUN_MINUTES && parseInt(process.env.AUTO_RUN_MINUTES, 10) < 30 ? process.env.AUTO_RUN_MINUTES : '1',
  backup_schedule: 'hourly',
  nav_bg: '#ffffff',
  nav_accent: '#d7193a',
  football_data_token: '',
  sports_competitions: 'PL,CL,PD,SA,BL1,FL1',
  highlight_channels: 'UCG5qGWdu8nIRZqJ_GgDwQ-w UCTv-XvfzLX3i4IGWAm4sbmA UCBJeMCIeLQos7wacox4hmLQ UC6UL29enLNe4mqwTfAyeNuw',
};

// Starter news sources (RSS), checked working in Dec 2026. Added once, only when no feeds exist yet.
// Edit or remove them any time on the News sources page.
const DEFAULT_FEEDS = [
  ['MyJoyOnline', 'https://www.myjoyonline.com/feed/', 'ghana'],
  ['Graphic Online', 'https://www.graphic.com.gh/news.feed?type=rss', 'ghana'],
  ['3News', 'https://3news.com/feed.xml', 'ghana'],
  ['MyJoyOnline Politics', 'https://www.myjoyonline.com/politics/feed/', 'politics'],
  ['MyJoyOnline Business', 'https://www.myjoyonline.com/business/feed/', 'business'],
  ['BBC Business', 'https://feeds.bbci.co.uk/news/business/rss.xml', 'business'],
  ['BBC Africa', 'https://feeds.bbci.co.uk/news/world/africa/rss.xml', 'africa'],
  ['UN News Africa', 'https://news.un.org/feed/subscribe/en/news/region/africa/feed/rss.xml', 'africa'],
  ['BBC World', 'https://feeds.bbci.co.uk/news/world/rss.xml', 'world'],
  ['Al Jazeera', 'https://www.aljazeera.com/xml/rss/all.xml', 'world'],
  ['GhanaSoccernet', 'https://ghanasoccernet.com/rss', 'sports'],
  ['MyJoyOnline Entertainment', 'https://www.myjoyonline.com/entertainment/feed/', 'entertainment'],
  ['Ameyaw Debrah', 'https://ameyawdebrah.com/feed/', 'entertainment'],
  ['TechCabal', 'https://techcabal.com/feed/', 'technology'],
];

async function migrate() {
  await pool.query(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  for (let i = 0; i < CATEGORIES.length; i++) {
    const [slug, name, heading] = CATEGORIES[i];
    await q(
      `INSERT INTO categories (slug, name, heading, position) VALUES ($1,$2,$3,$4)
       ON CONFLICT (slug) DO NOTHING`, [slug, name, heading, i]);
  }
  const nFeeds = await one('SELECT count(*)::int AS n FROM feeds');
  const seeded = await one(`SELECT value FROM settings WHERE key='feeds_seeded'`);
  if (nFeeds.n === 0 && !seeded) {
    for (const [name, url, cat] of DEFAULT_FEEDS) {
      await q(`INSERT INTO feeds (name, url, category_id) VALUES ($1,$2,(SELECT id FROM categories WHERE slug=$3)) ON CONFLICT (url) DO NOTHING`, [name, url, cat]);
    }
    console.log('Added ' + DEFAULT_FEEDS.length + ' starter news sources');
  }
  await q(`INSERT INTO settings (key, value) VALUES ('feeds_seeded','true') ON CONFLICT (key) DO NOTHING`);
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) {
    await q('INSERT INTO settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO NOTHING', [k, v]);
  }
}

let cache = null, cacheAt = 0;
async function settings(force) {
  if (!force && cache && Date.now() - cacheAt < 15000) return cache;
  const rows = await many('SELECT key, value FROM settings');
  cache = { ...DEFAULT_SETTINGS };
  rows.forEach(r => { cache[r.key] = r.value ?? ''; });
  cacheAt = Date.now();
  return cache;
}
async function setSetting(key, value) {
  await q('INSERT INTO settings (key, value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, value]);
  cache = null;
}

async function log(dept, message, articleId = null) {
  await q('INSERT INTO activity (dept, message, article_id) VALUES ($1,$2,$3)', [dept, String(message).slice(0, 1000), articleId]);
}

module.exports = { pool, q, one, many, migrate, settings, setSetting, log, CATEGORIES };
