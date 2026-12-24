import { resetDb } from './helpers.js';
import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';
import express from 'express';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { requireAuth, requireRole } from '../src/auth/middleware.js';

const app = createApp();

async function signup(email: string, extra: Record<string, unknown> = {}) {
  return request(app)
    .post('/api/auth/signup')
    .send({ email, password: 'password123', name: 'Test Fan', ...extra });
}

describe('auth', () => {
  before(resetDb);

  it('signs up a fan and returns token + user without the password hash', async () => {
    const res = await signup('fan1@test.dev');
    assert.equal(res.status, 201);
    assert.equal(typeof res.body.token, 'string');
    assert.deepEqual(Object.keys(res.body.user).sort(), ['email', 'id', 'name', 'role']);
    assert.equal(res.body.user.role, 'fan');
  });

  it('normalises email and rejects a duplicate with 409', async () => {
    await signup('Dupe@Test.dev');
    const res = await signup('  dupe@test.DEV ');
    assert.equal(res.status, 409);
  });

  it('ignores a role sent by the client', async () => {
    const res = await signup('sneaky@test.dev', { role: 'admin' });
    assert.equal(res.status, 201);
    assert.equal(res.body.user.role, 'fan');
  });

  it('gives the admin role only to configured admin emails', async () => {
    const res = await signup('admin@test.dev');
    assert.equal(res.body.user.role, 'admin');
  });

  it('validates input', async () => {
    assert.equal((await signup('not-an-email')).status, 400);
    assert.equal((await signup('short@test.dev', { password: 'abc' })).status, 400);
    assert.equal((await signup('noname@test.dev', { name: '  ' })).status, 400);
    const bad = await request(app).post('/api/auth/login').set('content-type', 'application/json').send('{bad');
    assert.equal(bad.status, 400);
  });

  it('logs in with correct credentials and rejects wrong ones identically', async () => {
    await signup('login@test.dev');
    const ok = await request(app)
      .post('/api/auth/login')
      .send({ email: 'LOGIN@test.dev', password: 'password123' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.email, 'login@test.dev');
    assert.equal(typeof ok.body.token, 'string');

    const wrongPass = await request(app)
      .post('/api/auth/login')
      .send({ email: 'login@test.dev', password: 'wrong-password' });
    const noUser = await request(app)
      .post('/api/auth/login')
      .send({ email: 'ghost@test.dev', password: 'password123' });
    assert.equal(wrongPass.status, 401);
    assert.equal(noUser.status, 401);
    assert.deepEqual(wrongPass.body, noUser.body);
  });

  it('GET /api/auth/me needs a valid bearer token', async () => {
    const { body } = await signup('me@test.dev');
    const ok = await request(app).get('/api/auth/me').set('Authorization', `Bearer ${body.token}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.body.user.email, 'me@test.dev');

    assert.equal((await request(app).get('/api/auth/me')).status, 401);
    const forged = jwt.sign({ role: 'admin' }, 'wrong-secret', { subject: String(body.user.id) });
    assert.equal(
      (await request(app).get('/api/auth/me').set('Authorization', `Bearer ${forged}`)).status,
      401,
    );
  });

  it('enforces roles on the server, reading the role from the database', async () => {
    const guarded = express();
    guarded.get('/admin', requireAuth, requireRole('admin'), (_req, res) => {
      res.json({ ok: true });
    });
    guarded.use((err: { status?: number }, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
      res.status(err.status ?? 500).end();
    });

    const fan = (await signup('rolefan@test.dev')).body;
    const admin = (
      await request(app).post('/api/auth/login').send({ email: 'admin@test.dev', password: 'password123' })
    ).body;
    // A fan's token with a tampered role claim is still a fan: the role comes from the DB.
    const tampered = jwt.sign({ role: 'admin' }, 'test-secret', { subject: String(fan.user.id) });

    assert.equal((await request(guarded).get('/admin').set('Authorization', `Bearer ${fan.token}`)).status, 403);
    assert.equal((await request(guarded).get('/admin').set('Authorization', `Bearer ${tampered}`)).status, 403);
    assert.equal((await request(guarded).get('/admin').set('Authorization', `Bearer ${admin.token}`)).status, 200);
  });
});
