// Usage: npm run create-admin -- email@example.com "Full Name" "a-long-password"
const bcrypt = require('bcryptjs');
const db = require('./db');

(async () => {
  const [email, name, pass] = process.argv.slice(2);
  if (!email || !name || !pass || pass.length < 10) {
    console.log('Usage: npm run create-admin -- email@example.com "Full Name" "password-of-10+-chars"');
    process.exit(1);
  }
  await db.migrate();
  await db.q(`INSERT INTO users (email, name, password_hash, role) VALUES ($1,$2,$3,'admin')
    ON CONFLICT (email) DO UPDATE SET password_hash=EXCLUDED.password_hash, role='admin', active=true`,
    [email.toLowerCase(), name, await bcrypt.hash(pass, 12)]);
  console.log('Admin ready: ' + email);
  await db.pool.end();
})().catch(e => { console.error(e); process.exit(1); });
