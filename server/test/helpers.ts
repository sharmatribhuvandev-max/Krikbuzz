// Import this FIRST in any test that touches the database: ES modules evaluate in
// import order, so these env vars are set before config.ts reads them.
import { after } from 'node:test';

const base = process.env.DATABASE_URL ?? 'postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz';
const TEST_DB = 'krikbuzz_test';
process.env.DATABASE_URL = base.replace(/\/[^/?]+(\?|$)/, `/${TEST_DB}$1`);
process.env.ADMIN_EMAILS = 'admin@test.dev';
process.env.JWT_SECRET = 'test-secret';

let ready: Promise<void> | undefined;

/** Creates the test database if needed, migrates it and empties every table. */
export function resetDb(): Promise<void> {
  ready ??= (async () => {
    const pg = (await import('pg')).default;
    const admin = new pg.Client({ connectionString: base.replace(/\/[^/?]+(\?|$)/, '/postgres$1') });
    await admin.connect();
    const { rowCount } = await admin.query('SELECT 1 FROM pg_database WHERE datname = $1', [TEST_DB]);
    if (!rowCount) await admin.query(`CREATE DATABASE ${TEST_DB}`);
    await admin.end();

    const { migrate } = await import('../src/db/migrate.js');
    const { pool } = await import('../src/db/pool.js');
    await migrate(pool);
    await pool.query('TRUNCATE users, balls, innings_summaries, push_subscriptions RESTART IDENTITY CASCADE');
    await pool.query('UPDATE matches SET last_seq = 0');
    await pool.query("DELETE FROM matches WHERE id <> 'demo'");
  })();
  return ready;
}

after(async () => {
  if (!ready) return;
  const { pool } = await import('../src/db/pool.js');
  await pool.end();
});
