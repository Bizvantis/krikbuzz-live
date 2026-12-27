// Values the server creates for itself exactly once, such as key pairs. They
// live in the database so that restarts and other instances use the same ones.
import { query } from './index.js';

export async function getOrCreateSetting(key, create) {
  const read = async () => (await query('SELECT value FROM app_settings WHERE key = $1', [key])).rows[0]?.value;
  const existing = await read();
  if (existing) return existing;
  // If two instances get here together, one insert wins and both read that one back.
  await query('INSERT INTO app_settings (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [key, create()]);
  return read();
}
