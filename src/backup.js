// Backups: the whole database plus uploaded images in one file
// (newsdesk24-backup.tar.gz). Kept on the server and, if connected, on Google
// Drive, where the same file is overwritten each time.
// Restore puts everything back on a fresh install.
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const tar = require('tar');
const { pool, q, many, log, settings, setSetting } = require('./db');

const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads');
const BACKUP_DIR = process.env.BACKUP_DIR || '/data/backups';
const FILE_NAME = 'newsdesk24-backup.tar.gz';
const LATEST = () => path.join(BACKUP_DIR, FILE_NAME);

// Tables in the order they must be restored (parents before children).
const TABLES = ['users', 'categories', 'feeds', 'feed_items', 'articles', 'sources', 'approvals', 'campaigns', 'revenue', 'views_hourly', 'activity', 'settings'];

let busy = false;

async function createBackup() {
  if (busy) throw new Error('A backup is already running.');
  busy = true;
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'nd24-bak-'));
  try {
    const db = { app: 'newsdesk24', version: 1, created_at: new Date().toISOString(), tables: {} };
    for (const t of TABLES) db.tables[t] = await many(`SELECT * FROM ${t}`);
    await fsp.writeFile(path.join(tmp, 'db.json'), JSON.stringify(db));
    const up = path.join(tmp, 'uploads');
    await fsp.mkdir(up);
    if (fs.existsSync(UPLOAD_DIR)) await fsp.cp(UPLOAD_DIR, up, { recursive: true, filter: src => !src.includes(`${path.sep}.`) });
    await fsp.mkdir(BACKUP_DIR, { recursive: true });
    const part = LATEST() + '.part';
    await tar.c({ gzip: true, file: part, cwd: tmp, portable: true }, ['db.json', 'uploads']);
    await fsp.rename(part, LATEST());
    const st = await fsp.stat(LATEST());
    const rows = Object.values(db.tables).reduce((n, r) => n + r.length, 0);
    await setSetting('backup_last_at', new Date().toISOString());
    await setSetting('backup_last_size', String(st.size));
    await setSetting('backup_last_error', '');
    let drive = null;
    const s = await settings(true);
    if (s.gdrive_refresh_token) {
      try { drive = await uploadToDrive(LATEST()); await setSetting('backup_drive_at', new Date().toISOString()); }
      catch (e) { drive = 'failed: ' + e.message; await setSetting('backup_last_error', 'Google Drive: ' + e.message); }
    }
    await log('Backup', `Backed up ${rows} records and images (${(st.size / 1048576).toFixed(1)} MB)` + (drive && !String(drive).startsWith('failed') ? ' and uploaded to Google Drive' : drive ? ' but Google Drive ' + drive : ''));
    return { size: st.size, rows, drive };
  } catch (e) {
    await setSetting('backup_last_error', e.message).catch(() => {});
    await log('Backup', 'Backup failed: ' + e.message).catch(() => {});
    throw e;
  } finally {
    busy = false;
    fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

// Replaces everything in the database and the images with the backup's contents.
async function restoreBackup(file, actor = 'Restore') {
  if (busy) throw new Error('A backup or restore is already running.');
  busy = true;
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'nd24-res-'));
  try {
    await tar.x({ file, cwd: tmp, strict: true, filter: p => p === 'db.json' || p.startsWith('uploads/') || p === 'uploads' });
    const db = JSON.parse(await fsp.readFile(path.join(tmp, 'db.json'), 'utf8'));
    if (db.app !== 'newsdesk24' || !db.tables) throw new Error('This is not a NewsDesk 24 backup file.');
    const client = await pool.connect();
    let rows = 0;
    try {
      await client.query('BEGIN');
      await client.query(`TRUNCATE ${TABLES.slice().reverse().join(', ')} RESTART IDENTITY CASCADE`);
      for (const t of TABLES) {
        const list = db.tables[t] || [];
        if (!list.length) continue;
        const cols = (await client.query(`SELECT column_name, data_type FROM information_schema.columns WHERE table_name=$1`, [t])).rows;
        const known = new Map(cols.map(c => [c.column_name, c.data_type]));
        for (const r of list) {
          const keys = Object.keys(r).filter(k => known.has(k));
          const vals = keys.map(k => (known.get(k) === 'jsonb' && r[k] !== null ? JSON.stringify(r[k]) : r[k]));
          await client.query(`INSERT INTO ${t} (${keys.map(k => '"' + k + '"').join(',')}) VALUES (${keys.map((_, i) => '$' + (i + 1)).join(',')})`, vals);
          rows++;
        }
        if (known.has('id')) await client.query(`SELECT setval(pg_get_serial_sequence('${t}', 'id'), GREATEST((SELECT COALESCE(max(id), 0) FROM ${t}), 1))`).catch(() => {});
      }
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK').catch(() => {});
      throw e;
    } finally { client.release(); }
    const up = path.join(tmp, 'uploads');
    if (fs.existsSync(up)) { await fsp.mkdir(UPLOAD_DIR, { recursive: true }); await fsp.cp(up, UPLOAD_DIR, { recursive: true, force: true }); }
    await settings(true);
    await log(actor, `Restored a backup from ${db.created_at} (${rows} records)`);
    return { rows, created_at: db.created_at };
  } finally {
    busy = false;
    fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

// ---------- Google Drive (your own Google account, file access only) ----------
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
async function driveCreds() {
  const s = await settings(true);
  return { id: (s.gdrive_client_id || process.env.GOOGLE_CLIENT_ID || '').trim(), secret: (s.gdrive_client_secret || process.env.GOOGLE_CLIENT_SECRET || '').trim(), refresh: s.gdrive_refresh_token, fileId: s.gdrive_file_id, folderId: s.gdrive_folder_id };
}
function authUrl(clientId, redirectUri, state) {
  const p = new URLSearchParams({ client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: SCOPE, access_type: 'offline', prompt: 'consent', state });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + p;
}
async function exchangeCode(code, redirectUri) {
  const c = await driveCreds();
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: c.id, client_secret: c.secret, redirect_uri: redirectUri, grant_type: 'authorization_code' }) });
  const j = await r.json();
  if (!r.ok || !j.refresh_token) throw new Error(j.error_description || j.error || 'Google did not return a refresh token. Remove NewsDesk from your Google account permissions and connect again.');
  await setSetting('gdrive_refresh_token', j.refresh_token);
  await setSetting('gdrive_file_id', '');
  return true;
}
async function accessToken() {
  const c = await driveCreds();
  if (!c.refresh) throw new Error('Google Drive is not connected.');
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.id, client_secret: c.secret, refresh_token: c.refresh, grant_type: 'refresh_token' }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error_description || j.error || 'token error ' + r.status);
  return j.access_token;
}
async function ensureFolder(token) {
  const c = await driveCreds();
  if (c.folderId) {
    const r = await fetch(`https://www.googleapis.com/drive/v3/files/${c.folderId}?fields=id,trashed`, { headers: { Authorization: 'Bearer ' + token } });
    if (r.ok && !(await r.json()).trashed) return c.folderId;
  }
  const r = await fetch('https://www.googleapis.com/drive/v3/files?fields=id', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'NewsDesk 24 backups', mimeType: 'application/vnd.google-apps.folder' }) });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || 'could not create folder');
  await setSetting('gdrive_folder_id', j.id);
  return j.id;
}
// Uploads the backup, overwriting the same Drive file every time.
async function uploadToDrive(file) {
  const token = await accessToken();
  const c = await driveCreds();
  const data = await fsp.readFile(file);
  if (c.fileId) {
    const r = await fetch(`https://www.googleapis.com/upload/drive/v3/files/${c.fileId}?uploadType=media&fields=id`, { method: 'PATCH', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/gzip' }, body: data });
    if (r.ok) return 'updated';
    if (r.status !== 404) throw new Error('Drive upload error ' + r.status + ': ' + (await r.text()).slice(0, 200));
  }
  const folder = await ensureFolder(token);
  const boundary = 'nd24' + Date.now();
  const meta = JSON.stringify({ name: FILE_NAME, parents: [folder], mimeType: 'application/gzip' });
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n--${boundary}\r\nContent-Type: application/gzip\r\n\r\n`),
    data, Buffer.from(`\r\n--${boundary}--`),
  ]);
  const r = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'multipart/related; boundary=' + boundary }, body });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || 'Drive upload error ' + r.status);
  await setSetting('gdrive_file_id', j.id);
  return 'created';
}
// Downloads the Drive copy, for restoring on a new machine.
async function downloadFromDrive(dest) {
  const token = await accessToken();
  const c = await driveCreds();
  let fileId = c.fileId;
  if (!fileId) {
    // A fresh install: find the backup this app uploaded before.
    const qs = new URLSearchParams({ q: `name='${FILE_NAME}' and trashed=false`, fields: 'files(id,modifiedTime)', orderBy: 'modifiedTime desc', pageSize: '1' });
    const f = await (await fetch('https://www.googleapis.com/drive/v3/files?' + qs, { headers: { Authorization: 'Bearer ' + token } })).json();
    fileId = f.files?.[0]?.id;
    if (!fileId) throw new Error('No NewsDesk backup found on this Google Drive.');
  }
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`, { headers: { Authorization: 'Bearer ' + token } });
  if (!r.ok) throw new Error('Drive download error ' + r.status);
  await fsp.writeFile(dest, Buffer.from(await r.arrayBuffer()));
  return dest;
}

// Hourly or daily, as chosen on the Backup page. Checked every 10 minutes.
function start() {
  const cron = require('node-cron');
  cron.schedule('*/10 * * * *', async () => {
    try {
      const s = await settings();
      const every = { hourly: 3600e3, '6h': 6 * 3600e3, daily: 24 * 3600e3 }[s.backup_schedule];
      if (!every) return;
      const last = s.backup_last_at ? new Date(s.backup_last_at).getTime() : 0;
      if (Date.now() - last >= every - 60e3) await createBackup();
    } catch (e) { console.error('backup', e.message); }
  });
}

module.exports = { createBackup, restoreBackup, uploadToDrive, downloadFromDrive, authUrl, exchangeCode, driveCreds, start, LATEST, BACKUP_DIR, FILE_NAME, isBusy: () => busy };
