# NewsDesk 24

A news website with its own AI control centre. AI departments find, draft, edit, fact-check and optimise stories. **Sensitive stories always need a human editor; everyday stories can optionally be published by AI after automated fact-checking.**

- **Public site:** front page with breaking ticker, Ghana, Africa, World, Politics, Business, Sports, Entertainment, Technology and Videos. Also search, article pages with sources and an AI disclosure, Google News sitemap, RSS, robots.txt and ads.txt.
- **AI control centre** at `/admin`: dashboard of all nine AI departments, story pipeline, story editor, news sources (RSS), advertising, finance, analytics, users and settings.
- **Advertising:** Google AdSense, direct campaigns, banners, video ads and sponsored stories, with impression and click tracking.
- **Stack:** Node.js 22 (Express + EJS), PostgreSQL 16, Ollama (self-hosted AI, or OpenAI if you prefer), Docker. Fonts are served from the app itself.

## Install in one step (any Linux PC or server)

You need a Linux machine (Ubuntu, Debian, Omarchy, Raspberry Pi OS 64-bit…) with internet. Docker is installed for you if it is missing.

```bash
git clone https://github.com/adamu3k/NewsDesk-24.git
cd NewsDesk-24
./install.sh
```

The script asks five questions (port, web address, admin email and password, Ollama address), creates `.env` with strong random secrets, builds and starts everything, and prints the links:

- Website: `http://<this-pc>:3000`
- Control centre: `/admin`
- Phone app: `/admin/app` (open it in Chrome on Android and tap **Install**)

Update later with `git pull && ./install.sh`. Your data and settings are kept.

### AI machine (Ollama)

The AI runs on a separate PC on your network, so the website server stays light.

1. On that PC: install [Ollama](https://ollama.com/download), then run `ollama pull qwen2.5:3b`.
2. Let other machines reach it: set `OLLAMA_HOST=0.0.0.0` (Linux: `sudo systemctl edit ollama`, add `Environment="OLLAMA_HOST=0.0.0.0"`, then `sudo systemctl restart ollama`) and allow port 11434 in the firewall.
3. Put its address in `.env` as `OLLAMA_URL=http://<ai-pc-ip>:11434` (the install script asks for it), and reserve that IP in your router.

## Move to a new PC, or recover after a crash

1. On the old site, open **Control centre → Backup** and press **Back up now**, or take the latest `newsdesk24-backup.tar.gz` from Google Drive (folder *NewsDesk 24 backups*).
2. On the new PC:

   ```bash
   git clone https://github.com/adamu3k/NewsDesk-24.git && cd NewsDesk-24
   ./install.sh --restore ~/Downloads/newsdesk24-backup.tar.gz
   ```

3. Sign in with an account from the backup. Stories, users, settings, ads, finance records and images are all back. Google Drive stays connected because its settings are in the backup.

You can also restore from the browser: install normally, sign in with the new admin account, open **Backup → Restore**, choose the file and type `RESTORE`.

## Backups

The **Backup** page (admins only) makes one file, `newsdesk24-backup.tar.gz`, holding the whole database and every uploaded image.

- **Schedule:** every hour (default), every 6 hours or every day. Each backup replaces the last one.
- **Google Drive:** connect your own Google account once; each backup then overwrites the same file in the Drive folder *NewsDesk 24 backups*. NewsDesk can only see files it created there (Google scope `drive.file`).
- **Download:** a button gives you the latest file at any time.
- **Command line:** `docker compose exec app node src/backup-cli.js backup`, `… restore <file>`, or `… restore-drive`.

Google Drive setup, once (about 5 minutes):

1. Open [Google Cloud](https://console.cloud.google.com/projectcreate) with the Google account whose Drive you want, and create a project.
2. **APIs & Services → Library → Google Drive API → Enable.**
3. **Google Auth Platform (OAuth consent screen):** External, add your email as a test user, then **Publish app**, so the connection does not expire after 7 days.
4. **Clients → Create client → Web application.** Authorised redirect URI: `https://<your-site>/admin/backup/google/callback` (the Backup page shows the exact one).
5. Paste the client ID and secret on the Backup page (or `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` in `.env`), save, and press **Connect Google Drive**.

## Deploy on Coolify instead

1. In Coolify: **New Resource → this GitHub repo → Build Pack: Docker Compose**. It reads `docker-compose.yml`.
2. Under **Environment Variables**, paste `.env.example` and fill in `PUBLIC_URL`, `SESSION_SECRET` and `POSTGRES_PASSWORD` (`openssl rand -hex 32` each), `ADMIN_EMAIL`, `ADMIN_PASSWORD`, `OLLAMA_URL` and `N8N_API_KEY`.
3. Set the domain on the **app** service, port **3000**, and deploy.

Data lives in three volumes: `pgdata` (database), `uploads` (images) and `backups`.

## Phone app

Open `https://<your-site>/admin/app` in Chrome on Android, sign in (tick *Keep me signed in*), then tap **Install**. You get:

- **Status:** AI machine online or offline, stories waiting, published today, errors, and whether the website, n8n, Postiz, NocoDB, Coolify and MinIO are up.
- **Approve:** every waiting story with Approve, Clean & approve, or Reject. Tap a story to read it with its sources and fact-check.
- **AI posts:** stories the AI published by itself, to mark reviewed or take down.
- **Activity:** everything the AI and your team did, with problems marked.

Watch other services by setting `MONITOR_URLS=Name|https://url,Other|https://url`.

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
| Sensitive stories | Politics, elections, courts, crime, deaths, disasters, health, religion and allegations are flagged automatically, or by hand. They need **2 different editors**, and the author cannot approve their own. |
| Edits reset approval | Changing the headline, standfirst or body after approval starts the approvals again. |
| Open markers | A story with `[NEEDS CONFIRMATION]` left in the body cannot be approved as it is. The Chief AI, or an editor in the phone app, can remove those sentences and publish the rest. |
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

The AI runs on your own Ollama machine, so there is no API bill. With auto-run on, the Chief AI starts the next cycle a minute after the last one ends, so a story goes live as soon as it is ready. Each story needs 4 to 5 AI calls; on a CPU-only machine each takes several minutes with `qwen2.5:3b`, so expect a few stories an hour. A GPU makes this many times faster. Small local models write less well than OpenAI, so keep an eye on AI-published stories. Switch with `AI_PROVIDER=openai` + `OPENAI_API_KEY`.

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
