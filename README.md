# NewsDesk 24

A news website with its own AI control centre. AI departments find, draft, edit, fact-check and optimise stories. **Sensitive stories always need a human editor; everyday stories can optionally be published by AI after automated fact-checking.**

- **Public site:** front page with breaking ticker, Ghana, Africa, World, Politics, Business, Sports, Entertainment, Technology and Videos. Also search, article pages with sources and an AI disclosure, Google News sitemap, RSS, robots.txt and ads.txt.
- **AI control centre** at `/admin`: dashboard of all nine AI departments, story pipeline, story editor, news sources (RSS), advertising, finance, analytics, users and settings.
- **Advertising:** Google AdSense, direct campaigns, banners, video ads and sponsored stories, with impression and click tracking.
- **Stack:** Node.js 22 (Express + EJS), PostgreSQL 16, Ollama (self-hosted AI, or OpenAI if you prefer), Docker. Fonts are served from the app itself.

## Deploy on Coolify

1. Push this folder to a GitHub repository (private is fine).
2. In Coolify: **New Resource → your repo → Build Pack: Docker Compose**. It reads `docker-compose.yml`.
3. Under **Environment Variables**, paste the contents of `.env.example` and fill in:
   - `PUBLIC_URL` – your domain, e.g. `https://news.example.com`
   - `SESSION_SECRET` and `POSTGRES_PASSWORD` – run `openssl rand -hex 32` for each
   - `ADMIN_EMAIL`, `ADMIN_PASSWORD` (10+ characters) – your first login
   - Nothing for AI: Ollama runs in the stack and downloads `qwen2.5:3b` on first start (about 2 GB). Set `OLLAMA_MODEL=qwen2.5:7b` on a 16 GB server for better writing, or `AI_PROVIDER=openai` with `OPENAI_API_KEY` to use OpenAI
   - `N8N_API_KEY` – any random string of 16+ characters, if you will connect n8n
4. Set the domain on the **app** service, port **3000**. Deploy.
5. Open `https://your-domain/admin`, sign in, and change your password under your name in the sidebar.

Uploaded images live in the `uploads` volume and the database in `pgdata`. Back up both. Coolify can schedule Postgres backups.

Without Coolify: `cp .env.example .env`, fill it in, then `docker compose up -d`. The app listens on port 3000.

## First steps after signing in

1. **Settings:** site name, tagline, contact email and Google Analytics ID (`G-…`).
2. **Users:** add editors and writers.
3. **News sources:** add RSS feeds you trust, such as agencies, government press releases and your own reporters' tip feeds. Each feed goes to one section.
4. **Story pipeline:** press **Draft with News AI** on a feed item, or **New story** to write your own. Then **Run AI step** at each stage, or switch on auto-run in Settings.
5. **Advertising:** add your AdSense Publisher ID and ad unit slot IDs, then book direct campaigns.

## How the pipeline and safeguards work

`Draft (News AI) → Editing (Editor AI) → Fact check → SEO → Human approval → Published`

| Rule | What it does |
|---|---|
| AI publishing (optional) | Off by default. With **Let AI approve and publish** on in Settings, the Chief AI publishes a story on its own only when it is not sensitive, has a source and a section, carries no `[NEEDS CONFIRMATION]`, and the Fact Checker found no unsupported claim or high risk. Everything else waits for an editor. AI-published stories are labelled on the site and listed on the dashboard until an editor marks them reviewed. |
| Sources | Every story needs at least 1 source link. A story cannot leave fact check without it. |
| Claim check | An editor must read the fact-check report and press **I have checked every claim**. The AI cannot browse the web, so it lists claims for a human to verify. |
| Sensitive stories | Politics, elections, courts, crime, deaths, disasters, health, religion and allegations are flagged automatically, or by hand. They need **2 sources** and **2 different editors**, and the author cannot approve their own. |
| Edits reset approval | Changing the headline, standfirst or body after approval starts the approvals again. |
| Open markers | A story with `[NEEDS CONFIRMATION]` left in the body cannot be approved. |
| Disclosure | AI-assisted stories show "AI-assisted · editor approved" and name the approving editors. |
| Original writing | News AI is told to write in its own words from the feed summary and keep the original link as a source, never copying text. |

**Roles:**
- **Writer:** creates and edits stories.
- **Editor:** also confirms facts, approves, publishes and unpublishes.
- **Admin:** also manages users, settings, deletions and finance entries.

## AI departments

| Department | Where it works |
|---|---|
| Chief AI Administrator | Runs news cycles (manually, or on a schedule when auto-run is on) and logs everything |
| News AI | Reads RSS feeds and drafts stories |
| Editor AI | Rewrites for clarity and house style, and leaves notes for the editor |
| Fact Checker AI | Lists claims and risks, and flags sensitive stories |
| SEO AI | Search title, description, tags and a clean URL |
| Social Media AI | Writes Facebook, X, WhatsApp, TikTok and Instagram posts on publish, and sends them to n8n |
| Advertising AI | Campaign booking, rotation and impression/click tracking |
| Finance AI | Records income and writes a monthly brief on request |
| Analytics AI | Counts page views per hour, top stories and sections |

By default the AI runs on your own server with Ollama, so there is no API bill. Each story needs 4 to 5 AI calls from draft to publish; on a CPU-only server each call takes roughly 30 seconds to 3 minutes with `qwen2.5:3b`. Small local models write less well than OpenAI, so keep an eye on AI-published stories. Switch with `AI_PROVIDER=openai` + `OPENAI_API_KEY`.

## n8n integration

**Outgoing.** Set the webhook URL in Settings, or with `N8N_PUBLISH_WEBHOOK`. Every published story is POSTed as:

```json
{ "event": "article.published", "id": 12, "title": "…", "dek": "…", "url": "https://…/article/…",
  "category": "ghana", "image_url": "/uploads/…", "tags": ["…"],
  "social_posts": { "facebook": "…", "x": "…", "whatsapp": "…", "tiktok_caption": "…", "instagram": "…" },
  "published_at": "…" }
```

Use it in n8n to post to your Facebook Page, X, Telegram or WhatsApp channel.

**Incoming.** Send header `x-api-key: <N8N_API_KEY>`.

- `POST /api/drafts` with `{ "title", "summary", "body", "link", "category": "ghana", "ai_draft": true }`. This adds a tip or wire story as a draft. It still needs human approval.
- `POST /api/revenue` with `{ "source": "adsense", "amount": 1250.50, "received_on": "2026-12-01", "note": "…" }`. This records income, for example from an AdSense report workflow.
- `GET /api/published?since=2026-12-01T00:00:00Z` lists published stories with their links and social posts.
- `GET /api/stats` returns views today and stories awaiting approval.

## Local development

```bash
npm install
cp .env.example .env    # set DATABASE_URL=postgres://user:pass@localhost:5432/newsdesk and the rest
node --env-file=.env src/server.js
```

Reset an admin password from the server: `docker compose exec app npm run create-admin -- you@example.com "Your Name" "new-long-password"`
