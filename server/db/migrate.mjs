import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDbPool, describeDbTarget } from './client.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = path.join(__dirname, 'migrations');

export function loadMigrations(options = {}) {
  const skipOptionalTrgm = Boolean(options.skipOptionalTrgm);
  const files = fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith('.sql'))
    .sort();

  return files
    .filter((name) => !(skipOptionalTrgm && name.includes('search_indexes')))
    .map((name) => {
      const fullPath = path.join(MIGRATIONS_DIR, name);
      const sql = fs.readFileSync(fullPath, 'utf8');
      const checksum = crypto.createHash('sha256').update(sql).digest('hex');
      return { version: name, fullPath, sql, checksum };
    });
}

/**
 * Applies pending versioned SQL migrations inside individual transactions,
 * recording SHA-256 checksums in schema_migrations to catch accidental edits
 * to already-applied migrations.
 */
export async function runMigrations(pool, options = {}) {
  const migrations = loadMigrations(options);
  const applied = [];
  const skipped = [];

  await pool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version TEXT PRIMARY KEY,
      checksum TEXT NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  const existingRes = await pool.query('SELECT version, checksum FROM schema_migrations');
  const existing = new Map(existingRes.rows.map((r) => [r.version, r.checksum]));

  for (const migration of migrations) {
    if (existing.has(migration.version)) {
      const recordedChecksum = existing.get(migration.version);
      if (recordedChecksum !== migration.checksum) {
        throw new Error(
          `Migration checksum mismatch for "${migration.version}". Never edit an applied migration; create a new numbered migration file instead.`
        );
      }
      skipped.push(migration.version);
      continue;
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query(migration.sql);
      await client.query(
        'INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)',
        [migration.version, migration.checksum]
      );
      await client.query('COMMIT');
      applied.push(migration.version);
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`Migration "${migration.version}" failed and was rolled back: ${err.message}`);
    } finally {
      client.release();
    }
  }

  return { applied, skipped };
}

async function main() {
  const skipOptionalTrgm = process.argv.includes('--skip-trgm');
  const target = describeDbTarget();
  const pool = createDbPool();

  try {
    console.log(
      `[db:migrate] Connecting to ${target?.host}:${target?.port}/${target?.database}...`
    );
    const result = await runMigrations(pool, { skipOptionalTrgm });
    console.log(
      `[db:migrate] Applied: ${result.applied.length} (${result.applied.join(', ') || 'none'}) | Already applied: ${result.skipped.length}`
    );
  } finally {
    await pool.end();
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error('[db:migrate] ERROR:', err.message);
    process.exit(1);
  });
}
