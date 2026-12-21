import fs from 'node:fs/promises';
import pg from 'pg';
import { config } from '../config.js';
import { log } from '../log.js';

// BIGINT columns (seq, ids) come back as JS numbers; our values stay far below 2^53.
pg.types.setTypeParser(20, (v) => Number(v));

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  max: 10,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
});

pool.on('error', (err) => log.error('pg pool error', { err: err.message }));

export const query = (text, params) => pool.query(text, params);

export async function migrate() {
  const sql = await fs.readFile(new URL('./schema.sql', import.meta.url), 'utf8');
  await pool.query(sql);
}

export async function waitForDb(attempts = 30) {
  for (let i = 1; i <= attempts; i++) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (err) {
      if (i === attempts) throw err;
      log.warn('database not ready, retrying', { attempt: i, err: err.message });
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}
