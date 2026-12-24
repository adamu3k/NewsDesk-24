-- NewsDesk 24 schema. Safe to run on every start.
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'writer' CHECK (role IN ('admin','editor','writer')),
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS categories (
  id SERIAL PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  heading TEXT NOT NULL,
  position INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS feeds (
  id SERIAL PRIMARY KEY,
  name TEXT NOT NULL,
  url TEXT UNIQUE NOT NULL,
  category_id INT REFERENCES categories(id) ON DELETE SET NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  last_fetched_at TIMESTAMPTZ,
  last_error TEXT
);

CREATE TABLE IF NOT EXISTS feed_items (
  id SERIAL PRIMARY KEY,
  feed_id INT REFERENCES feeds(id) ON DELETE CASCADE,
  guid TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  link TEXT,
  summary TEXT,
  published_at TIMESTAMPTZ,
  article_id INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS articles (
  id SERIAL PRIMARY KEY,
  slug TEXT UNIQUE NOT NULL,
  title TEXT NOT NULL,
  dek TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  category_id INT REFERENCES categories(id) ON DELETE SET NULL,
  image_url TEXT,
  video_url TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','edit','fact','seo','review','published','rejected')),
  sensitive BOOLEAN NOT NULL DEFAULT FALSE,
  sensitive_reason TEXT,
  ai_assisted BOOLEAN NOT NULL DEFAULT FALSE,
  sponsored_label TEXT,
  breaking BOOLEAN NOT NULL DEFAULT FALSE,
  author_id INT REFERENCES users(id) ON DELETE SET NULL,
  seo_title TEXT,
  seo_description TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}',
  editor_notes TEXT,
  fact_report JSONB,
  facts_verified_by INT REFERENCES users(id) ON DELETE SET NULL,
  social_posts JSONB,
  views INT NOT NULL DEFAULT 0,
  published_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS articles_status_idx ON articles(status, published_at DESC);
CREATE INDEX IF NOT EXISTS articles_cat_idx ON articles(category_id, published_at DESC);

ALTER TABLE articles ADD COLUMN IF NOT EXISTS ai_published BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS reviewed_by INT REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE feed_items ADD COLUMN IF NOT EXISTS image_url TEXT;
ALTER TABLE articles ADD COLUMN IF NOT EXISTS ai_checked BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS sources (
  id SERIAL PRIMARY KEY,
  article_id INT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  title TEXT,
  added_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS approvals (
  article_id INT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (article_id, user_id)
);

CREATE TABLE IF NOT EXISTS campaigns (
  id SERIAL PRIMARY KEY,
  advertiser TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('direct','sponsored','banner','video')),
  placement TEXT NOT NULL CHECK (placement IN ('home_top','sidebar','in_article','section_top','video')),
  image_url TEXT,
  link_url TEXT,
  headline TEXT,
  video_url TEXT,
  starts_on DATE,
  ends_on DATE,
  budget NUMERIC(12,2) NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  impressions INT NOT NULL DEFAULT 0,
  clicks INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS revenue (
  id SERIAL PRIMARY KEY,
  source TEXT NOT NULL CHECK (source IN ('adsense','direct','sponsored','banner','video','other')),
  campaign_id INT REFERENCES campaigns(id) ON DELETE SET NULL,
  amount NUMERIC(12,2) NOT NULL,
  received_on DATE NOT NULL DEFAULT CURRENT_DATE,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS views_hourly (
  hour TIMESTAMPTZ PRIMARY KEY,
  count INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS activity (
  id SERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  dept TEXT NOT NULL,
  message TEXT NOT NULL,
  article_id INT
);
CREATE INDEX IF NOT EXISTS activity_at_idx ON activity(at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);

-- Let the Chief AI look again at recent waiting stories that still carry
-- [NEEDS CONFIRMATION] marks (it now removes those sentences before publishing).
UPDATE articles SET ai_checked=false WHERE status='review' AND ai_checked AND created_at > now() - interval '5 days' AND body ILIKE '%[NEEDS CONFIRMATION]%';
