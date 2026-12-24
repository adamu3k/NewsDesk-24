const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const helmet = require('helmet');
const compression = require('compression');
const { marked } = require('marked');
const sanitizeHtml = require('sanitize-html');
const db = require('./db');

if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is required'); process.exit(1); }
if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 24) {
  console.error('SESSION_SECRET must be set to a random string of at least 24 characters'); process.exit(1);
}

const app = express();
app.set('trust proxy', 1);
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));
app.disable('x-powered-by');

// CSP is off because Google AdSense and Analytics load scripts from many Google domains.
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(compression());
app.use(express.urlencoded({ extended: false, limit: '2mb' }));
app.use(express.json({ limit: '2mb' }));

const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d' }));
app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: '7d' }));
// Fonts are served from this server, not Google.
app.use('/fonts/inter', express.static(path.dirname(require.resolve('@fontsource/inter/package.json')) + '/files', { maxAge: '365d', immutable: true }));
app.use('/fonts/newsreader', express.static(path.dirname(require.resolve('@fontsource/newsreader/package.json')) + '/files', { maxAge: '365d', immutable: true }));

// Behind Cloudflare Tunnel the hop into Coolify is plain HTTP, so the proxy may report http.
// Cloudflare's own header says what the visitor really used; trust it so secure login cookies work.
app.use((req, res, next) => {
  const v = req.get('cf-visitor');
  if (v && /"scheme"\s*:\s*"https"/.test(v)) req.headers['x-forwarded-proto'] = 'https';
  next();
});

app.use(session({
  proxy: true,
  store: new PgSession({ pool: db.pool, createTableIfMissing: true }),
  name: 'nd24.sid',
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.COOKIE_SECURE !== 'false' && process.env.NODE_ENV === 'production', maxAge: 1000 * 60 * 60 * 12 },
}));

// Helpers available in every view.
const mdToHtml = md => sanitizeHtml(marked.parse(md || ''), {
  allowedTags: sanitizeHtml.defaults.allowedTags.concat(['img', 'h2', 'h3', 'figure', 'figcaption']),
  allowedAttributes: { a: ['href', 'title', 'rel', 'target'], img: ['src', 'alt', 'title'] },
  allowedSchemes: ['http', 'https', 'mailto'],
});
app.locals.md = mdToHtml;
app.locals.ago = d => {
  if (!d) return '';
  const m = Math.round((Date.now() - new Date(d).getTime()) / 60000);
  if (m < 1) return 'Just now';
  if (m < 60) return m + ' min ago';
  if (m < 1440) return Math.floor(m / 60) + ' h ago';
  return new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};
app.locals.fmtDate = d => d ? new Date(d).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: process.env.TZ || 'Africa/Accra' }) : '';
app.locals.num = n => Number(n || 0).toLocaleString('en-GB');
app.locals.money = (n, cur) => (cur || 'GH₵') + ' ' + Number(n || 0).toLocaleString('en-GB', { maximumFractionDigits: 2, minimumFractionDigits: Number(n || 0) % 1 ? 2 : 0 });

app.use(async (req, res, next) => {
  try {
    res.locals.site = await db.settings();
    res.locals.cats = await db.many('SELECT * FROM categories ORDER BY position');
    res.locals.navTheme = require('./theme').navTheme(res.locals.site);
    res.locals.user = req.session.user || null;
    res.locals.path = req.path;
    if (!req.session.csrf) req.session.csrf = crypto.randomBytes(24).toString('hex');
    res.locals.csrf = req.session.csrf;
    res.locals.flash = req.session.flash || null;
    delete req.session.flash;
    next();
  } catch (e) { next(e); }
});

app.get('/health', (req, res) => res.json({ ok: true }));
// Phone app files: public so Android can install the app before sign-in.
app.get('/admin/app/manifest.json', (req, res) => res.type('application/manifest+json').sendFile(path.join(__dirname, '..', 'public', 'app', 'manifest.json')));
app.get('/admin/app/sw.js', (req, res) => res.set({ 'Cache-Control': 'no-cache', 'Service-Worker-Allowed': '/admin/' }).type('application/javascript').sendFile(path.join(__dirname, '..', 'public', 'app', 'sw.js')));
app.use('/api', require('./routes/api'));
app.use('/admin', require('./routes/admin'));
app.use('/', require('./routes/public'));

app.use((req, res) => res.status(404).render('404'));
app.use((err, req, res, next) => {
  console.error(err);
  if (req.path.startsWith('/api')) return res.status(500).json({ error: err.message });
  res.status(500).render('404', { error: 'Something went wrong. ' + (req.session?.user ? err.message : '') });
});

const PORT = process.env.PORT || 3000;
(async () => {
  for (let i = 1; i <= 10; i++) {
    try { await db.migrate(); break; } catch (e) {
      console.error(`Database not ready (attempt ${i}/10): ${e.message}`);
      if (i === 10) process.exit(1);
      await new Promise(r => setTimeout(r, 3000));
    }
  }
  await require('./bootstrap')();
  require('./automation').start();
  require('./backup').start();
  // Give existing stories without a photo one from their source, in the background.
  setTimeout(() => require('./images').backfill(100).catch(e => console.error('photo backfill', e)), 5000);
  require('./ai').status().catch(() => {}); // starts the model download if it is missing
  app.listen(PORT, () => console.log('NewsDesk running on port ' + PORT));
})();
