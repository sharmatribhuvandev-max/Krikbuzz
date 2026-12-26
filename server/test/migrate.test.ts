import './helpers.js';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { describe, it } from 'node:test';
import pg from 'pg';
import { migrate } from '../src/db/migrate.js';

const base = process.env.DATABASE_URL!;
const url = (db: string) => base.replace(/\/[^/?]+(\?|$)/, `/${db}$1`);
const DB = 'krikbuzz_migrate_test';

describe('migrations', () => {
  it('run exactly once when several instances start at the same time', async () => {
    const admin = new pg.Client({ connectionString: url('postgres') });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
    await admin.query(`CREATE DATABASE ${DB}`);

    const pools = [1, 2, 3].map(() => new pg.Pool({ connectionString: url(DB), max: 2 }));
    try {
      const results = await Promise.all(pools.map((p) => migrate(p)));
      const files = readdirSync(new URL('../migrations/', import.meta.url)).filter((f) => f.endsWith('.sql')).sort();

      // Exactly one instance applied each migration; the others found nothing to do.
      assert.deepEqual(results.flat().sort(), files);
      const { rows } = await pools[0].query('SELECT name FROM schema_migrations ORDER BY name');
      assert.deepEqual(rows.map((r) => r.name), files);
      const demo = await pools[0].query("SELECT id FROM matches WHERE id = 'demo'");
      assert.equal(demo.rowCount, 1);
    } finally {
      await Promise.all(pools.map((p) => p.end()));
      await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
      await admin.end();
    }
  });
});
