import type { NextFunction, Request, Response } from 'express';
import { HttpError } from '../http/errors.js';
import { findUserById, type PublicUser, type Role } from '../users/repo.js';
import { verifyToken } from './tokens.js';

declare module 'express-serve-static-core' {
  interface Request {
    user?: PublicUser;
  }
}

export function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  return match ? match[1] : null;
}

/**
 * Requires a valid bearer token. The user (and so their role) is re-read from the
 * database on every request, so a demoted or deleted account loses access at once
 * rather than when its token expires.
 */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = bearerToken(req.headers.authorization);
  const userId = token ? verifyToken(token) : null;
  if (!userId) throw new HttpError(401, 'Authentication required');

  const user = await findUserById(userId);
  if (!user) throw new HttpError(401, 'Authentication required');

  req.user = user;
  next();
}

/** Attaches req.user when a valid token is sent; anonymous requests pass through. */
export async function optionalAuth(req: Request, _res: Response, next: NextFunction) {
  const token = bearerToken(req.headers.authorization);
  const userId = token ? verifyToken(token) : null;
  if (userId) req.user = (await findUserById(userId)) ?? undefined;
  next();
}

/** Use after requireAuth. */
export function requireRole(role: Role) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (req.user?.role !== role) throw new HttpError(403, 'Forbidden');
    next();
  };
}
