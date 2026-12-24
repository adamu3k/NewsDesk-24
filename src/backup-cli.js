// Command line backups, for use on the server:
//   docker compose exec app node src/backup-cli.js backup
//   docker compose exec app node src/backup-cli.js restore /data/backups/newsdesk24-backup.tar.gz
//   docker compose exec app node src/backup-cli.js restore-drive   (downloads the Google Drive copy, then restores it)
const path = require('path');
const db = require('./db');
const backup = require('./backup');

(async () => {
  const [cmd, file] = process.argv.slice(2);
  await db.migrate();
  if (cmd === 'backup') {
    const r = await backup.createBackup();
    console.log(`Backup saved to ${backup.LATEST()} (${(r.size / 1048576).toFixed(1)} MB, ${r.rows} records)` + (r.drive ? `, Google Drive: ${r.drive}` : ''));
  } else if (cmd === 'restore') {
    if (!file) throw new Error('Give the backup file, for example /data/backups/newsdesk24-backup.tar.gz');
    const r = await backup.restoreBackup(path.resolve(file), 'Command line');
    console.log(`Restored ${r.rows} records from the backup made ${r.created_at}. Restart the app: docker compose restart app`);
  } else if (cmd === 'restore-drive') {
    const dest = path.join(backup.BACKUP_DIR, 'from-drive.tar.gz');
    await backup.downloadFromDrive(dest);
    const r = await backup.restoreBackup(dest, 'Command line');
    console.log(`Restored ${r.rows} records from Google Drive (backup made ${r.created_at}). Restart the app: docker compose restart app`);
  } else {
    console.log('Use: node src/backup-cli.js backup | restore <file> | restore-drive');
  }
  process.exit(0);
})().catch(e => { console.error('Error: ' + e.message); process.exit(1); });
