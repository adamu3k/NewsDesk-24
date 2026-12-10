// Creates the first admin from env vars when the users table is empty.
const bcrypt = require('bcryptjs');
const { one, q, log } = require('./db');

module.exports = async function bootstrap() {
  const n = await one('SELECT count(*)::int AS n FROM users');
  if (n.n > 0) return;
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const pass = process.env.ADMIN_PASSWORD || '';
  if (!email || pass.length < 10) {
    console.warn('No users yet. Set ADMIN_EMAIL and ADMIN_PASSWORD (10+ characters) and restart, or run: npm run create-admin');
    return;
  }
  await q('INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,$4)',
    [email, process.env.ADMIN_NAME || 'Administrator', await bcrypt.hash(pass, 12), 'admin']);
  await log('Chief AI Administrator', 'First administrator account created for ' + email);
  console.log('Created admin user ' + email);
};
