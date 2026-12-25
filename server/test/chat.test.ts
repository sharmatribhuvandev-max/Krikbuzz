import { resetDb } from './helpers.js';
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import request from 'supertest';
import { setLlm } from '../src/ai/llm.js';
import { createApp } from '../src/app.js';
import { MemoryRateLimiter } from '../src/chat/rateLimit.js';
import { pool } from '../src/db/pool.js';
import { matchEvents, type MatchEvent } from '../src/events.js';

const app = createApp({ chatLimiter: new MemoryRateLimiter(5, 10_000) });

async function signup(email: string) {
  const res = await request(app)
    .post('/api/auth/signup')
    .send({ email, password: 'password123', name: email.split('@')[0] });
  return res.body.token as string;
}

const send = (token: string, text: unknown) =>
  request(app).post('/api/matches/demo/chat').set('Authorization', `Bearer ${token}`).send({ text });

describe('fan chat API', () => {
  let fan: string;
  let admin: string;

  before(async () => {
    await resetDb();
    setLlm(null);
    fan = await signup('chatter@test.dev');
    admin = await signup('admin@test.dev');
  });
  after(() => setLlm(null));

  it('requires auth and a 1–280 character message', async () => {
    assert.equal((await request(app).post('/api/matches/demo/chat').send({ text: 'hi' })).status, 401);
    assert.equal((await send(fan, '   ')).status, 400);
    assert.equal((await send(fan, 'x'.repeat(281))).status, 400);
    assert.equal((await send(fan, 42)).status, 400);
    const missing = await request(app)
      .post('/api/matches/nope/chat')
      .set('Authorization', `Bearer ${fan}`)
      .send({ text: 'hi' });
    assert.equal(missing.status, 404);
  });

  it('stores a message, broadcasts it in realtime and lists it', async () => {
    const events: MatchEvent[] = [];
    const off = matchEvents.subscribe((e) => events.push(e));
    const res = await send(fan, '  What a six!  ');
    off();
    assert.equal(res.status, 201);
    assert.equal(res.body.message.text, 'What a six!');
    assert.equal(res.body.message.name, 'chatter');

    const broadcast = events.find((e) => e.kind === 'message' && e.message.type === 'chat');
    assert.ok(broadcast && broadcast.kind === 'message');
    assert.deepEqual(broadcast.message.message, res.body.message);

    const list = await request(app).get('/api/matches/demo/chat');
    assert.equal(list.status, 200);
    assert.deepEqual(
      list.body.messages.map((m: { text: string }) => m.text),
      ['What a six!'],
    );
  });

  it('blocks abuse with 422, keeps it hidden but recorded for review', async () => {
    const other = await signup('rude@test.dev');
    const res = await send(other, 'you absolute ch00tiya');
    assert.equal(res.status, 422);
    assert.match(res.body.error, /blocked/i);

    const list = await request(app).get('/api/matches/demo/chat');
    assert.ok(!list.body.messages.some((m: { text: string }) => m.text.includes('ch00tiya')));
    const { rows } = await pool.query("SELECT status, moderation FROM chat_messages WHERE text LIKE '%ch00tiya%'");
    assert.equal(rows[0].status, 'blocked');
    assert.match(rows[0].moderation, /^rules:/);
  });

  it('uses the LLM verdict for abuse the word list misses', async () => {
    setLlm({ name: 'fake', complete: async () => '{"allowed": false, "reason": "targeted harassment"}' });
    const other = await signup('subtle@test.dev');
    const res = await send(other, 'everyone from your city should be ashamed to exist');
    setLlm(null);
    assert.equal(res.status, 422);
    assert.match(res.body.error, /targeted harassment/);
  });

  it('allows 5 messages per 10 seconds, then 429 with Retry-After', async () => {
    const spammer = await signup('spammer@test.dev');
    const statuses = [];
    for (let i = 0; i < 7; i++) statuses.push((await send(spammer, `msg ${i}`)).status);
    assert.deepEqual(statuses, [201, 201, 201, 201, 201, 429, 429]);
    const limited = await send(spammer, 'one more');
    assert.ok(Number(limited.headers['retry-after']) >= 1);
    // Other fans are unaffected.
    assert.equal((await send(await signup('calm@test.dev'), 'hello')).status, 201);
  });

  it('paginates with before and limit', async () => {
    const all = (await request(app).get('/api/matches/demo/chat?limit=100')).body.messages;
    const page = (await request(app).get(`/api/matches/demo/chat?limit=2&before=${all.at(-1).id}`)).body.messages;
    assert.deepEqual(
      page.map((m: { id: number }) => m.id),
      all.slice(-3, -1).map((m: { id: number }) => m.id),
    );
    assert.equal((await request(app).get('/api/matches/demo/chat?limit=0')).status, 400);
  });

  it('lets only admins delete a message, and broadcasts the deletion', async () => {
    const { body } = await send(await signup('oops@test.dev'), 'delete me');
    const id = body.message.id;
    const asFan = await request(app).delete(`/api/matches/demo/chat/${id}`).set('Authorization', `Bearer ${fan}`);
    assert.equal(asFan.status, 403);

    const events: MatchEvent[] = [];
    const off = matchEvents.subscribe((e) => events.push(e));
    const ok = await request(app).delete(`/api/matches/demo/chat/${id}`).set('Authorization', `Bearer ${admin}`);
    off();
    assert.equal(ok.status, 204);
    assert.ok(events.some((e) => e.kind === 'message' && e.message.type === 'chat_deleted' && e.message.id === id));
    const list = (await request(app).get('/api/matches/demo/chat?limit=100')).body.messages;
    assert.ok(!list.some((m: { id: number }) => m.id === id));
  });
});
