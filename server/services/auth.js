// Native bcrypt hashes on libuv's thread pool. A pure-JS version would hash on the
// event loop, and a burst of signups would then delay every ball for every fan.
import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import { query } from '../db/index.js';
import { HttpError } from '../http.js';
import { log } from '../log.js';

const DUMMY_HASH = bcrypt.hashSync('timing-equaliser-not-a-password', 10);

const publicUser = (u) => ({ id: u.id, email: u.email, name: u.name, role: u.role });

export function signToken(user) {
  return jwt.sign({ sub: String(user.id), role: user.role, name: user.name }, config.jwtSecret, {
    expiresIn: config.jwtTtl,
    algorithm: 'HS256',
  });
}

export async function signup({ email, password, name }) {
  const hash = await bcrypt.hash(password, 10);
  // Role is never taken from the request: every signup is a fan.
  const { rows } = await query(
    `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, $3, 'fan')
     ON CONFLICT (email) DO NOTHING RETURNING id, email, name, role`,
    [email, hash, name],
  );
  if (!rows.length) throw new HttpError(409, 'An account with this email already exists');
  const user = publicUser(rows[0]);
  return { token: signToken(user), user };
}

export async function login({ email, password }) {
  const { rows } = await query('SELECT id, email, name, role, password_hash FROM users WHERE email = $1', [email]);
  // Compare against a dummy hash when the user doesn't exist, so response time
  // doesn't reveal which emails are registered.
  const hash = rows[0]?.password_hash ?? DUMMY_HASH;
  const ok = await bcrypt.compare(password, hash);
  if (!rows.length || !ok) throw new HttpError(401, 'Invalid email or password');
  const user = publicUser(rows[0]);
  return { token: signToken(user), user };
}

/** Reads a Bearer token if present. Never rejects; sets req.user or leaves it null. */
export function authOptional(req, _res, next) {
  req.user = null;
  const header = req.get('authorization') || '';
  const [scheme, token] = header.split(' ');
  if (scheme?.toLowerCase() === 'bearer' && token) {
    try {
      const claims = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
      req.user = { id: Number(claims.sub), role: claims.role, name: claims.name };
    } catch {
      req.authError = 'Invalid or expired token';
    }
  }
  next();
}

export function requireAuth(req, _res, next) {
  if (!req.user) throw new HttpError(401, req.authError || 'Login required');
  next();
}

export const requireRole = (role) => (req, _res, next) => {
  if (!req.user) throw new HttpError(401, req.authError || 'Login required');
  if (req.user.role !== role) throw new HttpError(403, `Requires role: ${role}`);
  next();
};

/** Create or update accounts configured through env (admin + demo fan). */
export async function seedUsers() {
  const seeds = [
    { ...config.admin, role: 'admin' },
    { ...config.demoFan, role: 'fan' },
  ].filter((s) => s.email && s.password);
  for (const s of seeds) {
    const hash = await bcrypt.hash(s.password, 10);
    await query(
      `INSERT INTO users (email, password_hash, name, role) VALUES ($1, $2, $3, $4)
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash, role = EXCLUDED.role`,
      [s.email.toLowerCase(), hash, s.name, s.role],
    );
    log.info('seeded user', { email: s.email, role: s.role });
  }
}
