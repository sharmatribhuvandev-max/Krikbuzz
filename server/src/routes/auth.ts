import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth/middleware.js';
import { signToken } from '../auth/tokens.js';
import { config } from '../config.js';
import { HttpError, parseBody } from '../http/errors.js';
import { createUser, findUserByEmail } from '../users/repo.js';

const BCRYPT_ROUNDS = 10;
// Compared against when the email is unknown, so both failure paths take the same time.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_ROUNDS);

const email = z.string().trim().toLowerCase().pipe(z.email()).pipe(z.string().max(254));
// bcrypt only uses the first 72 bytes of a password.
const password = z.string().min(8).max(72);

const signupSchema = z.object({
  email,
  password,
  name: z.string().trim().min(1).max(50),
});

const loginSchema = z.object({
  email,
  password: z.string().min(1).max(72),
});

export const authRouter = Router();

authRouter.post('/signup', async (req, res) => {
  const body = parseBody(signupSchema, req.body);
  // The role is decided by the server, never by the request body.
  const role = config.adminEmails.includes(body.email) ? 'admin' : 'fan';
  const passwordHash = await bcrypt.hash(body.password, BCRYPT_ROUNDS);

  const user = await createUser({ email: body.email, name: body.name, passwordHash, role });
  if (!user) throw new HttpError(409, 'An account with this email already exists');

  res.status(201).json({ token: signToken(user), user });
});

authRouter.post('/login', async (req, res) => {
  const body = parseBody(loginSchema, req.body);
  const found = await findUserByEmail(body.email);
  const ok = await bcrypt.compare(body.password, found?.passwordHash ?? DUMMY_HASH);
  if (!found || !ok) throw new HttpError(401, 'Invalid email or password');

  const { passwordHash: _omit, ...user } = found;
  res.json({ token: signToken(user), user });
});

authRouter.get('/me', requireAuth, (req, res) => {
  res.json({ user: req.user });
});
