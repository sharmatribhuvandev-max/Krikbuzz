import jwt from 'jsonwebtoken';
import { config } from '../config.js';
import type { PublicUser } from '../users/repo.js';

const TOKEN_TTL = '7d';

export function signToken(user: PublicUser): string {
  return jwt.sign({ role: user.role }, config.jwtSecret, {
    algorithm: 'HS256',
    subject: String(user.id),
    expiresIn: TOKEN_TTL,
  });
}

/** Returns the user id from a valid token, or null for a missing, forged or expired one. */
export function verifyToken(token: string): number | null {
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    const id = typeof payload === 'object' ? Number(payload.sub) : NaN;
    return Number.isInteger(id) && id > 0 ? id : null;
  } catch {
    return null;
  }
}
