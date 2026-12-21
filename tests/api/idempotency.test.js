const express = require('express');
const request = require('supertest');
const { idempotency } = require('../../src/middleware/idempotency');
const { errorHandler } = require('../../src/middleware/errorHandler');
const { Client, loggedIn, resetDb, db } = require('../helpers');

let calls = 0;
let delayMs = 0;
let failWith = null;

// Small app: pretend-login from a header, then the real idempotency middleware, then a counting handler.
function makeApp() {
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { req.user = { id: Number(req.get('x-user')) }; next(); });
  app.use(idempotency);
  app.post('/orders', async (req, res) => {
    calls += 1;
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    if (failWith) return res.status(failWith).json({ error: 'boom' });
    return res.status(201).json({ created: calls, echo: req.body });
  });
  app.post('/other', (req, res) => res.status(201).json({ other: true }));
  app.post('/bad', (req, res) => res.status(422).json({ error: 'nope' }));
  app.get('/read', (req, res) => res.json({ ok: true }));
  app.use(errorHandler);
  return app;
}

const app = makeApp();
const post = (path, key, body = { amount: 10 }, user = 1) => {
  let r = request(app).post(path).set('x-user', String(user));
  if (key !== null) r = r.set('Idempotency-Key', key);
  return r.send(body);
};

beforeAll(resetDb);
beforeEach(async () => { calls = 0; delayMs = 0; failWith = null; await db('idempotency_keys').del(); });
afterAll(() => db.destroy());

describe('idempotency key rules', () => {
  test('a write without a key is rejected', async () => {
    const res = await post('/orders', null);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect(calls).toBe(0);
  });

  test.each(['short', 'has spaces in it', 'x'.repeat(65), 'bad/slash/chars'])('rejects bad key %p', async (k) => {
    const res = await post('/orders', k);
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_INVALID');
  });

  test('reads do not need a key', async () => {
    expect((await request(app).get('/read').set('x-user', '1')).status).toBe(200);
  });
});

describe('replaying the same request', () => {
  test('the action runs once and the second answer is a replay of the first', async () => {
    const first = await post('/orders', 'key-aaaa-0001');
    const second = await post('/orders', 'key-aaaa-0001');
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(first.headers['idempotent-replay']).toBeUndefined();
    expect(calls).toBe(1);
  });

  test('key order in the JSON body does not matter', async () => {
    await post('/orders', 'key-aaaa-0002', { a: 1, b: 2 });
    const again = await post('/orders', 'key-aaaa-0002', { b: 2, a: 1 });
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(calls).toBe(1);
  });

  test('an error answer (4xx) is stored and replayed too', async () => {
    const a = await post('/bad', 'key-aaaa-0003');
    const b = await post('/bad', 'key-aaaa-0003');
    expect(a.status).toBe(422);
    expect(b.status).toBe(422);
    expect(b.headers['idempotent-replay']).toBe('true');
  });

  test('the stored response lives in the idempotency_keys table', async () => {
    await post('/orders', 'key-aaaa-0004');
    const row = await db('idempotency_keys').where({ key: 'key-aaaa-0004' }).first();
    expect(row.status_code).toBe(201);
    expect(row.response_body.created).toBe(1);
    expect(row.request_hash).toHaveLength(64);
  });
});

describe('misuse of a key', () => {
  test('same key with a different body is rejected', async () => {
    await post('/orders', 'key-aaaa-0005', { amount: 10 });
    const res = await post('/orders', 'key-aaaa-0005', { amount: 99 });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(calls).toBe(1);
  });

  test('same key on a different URL is rejected', async () => {
    await post('/orders', 'key-aaaa-0006');
    const res = await post('/other', 'key-aaaa-0006');
    expect(res.status).toBe(422);
  });

  test('two customers can use the same key independently', async () => {
    const a = await post('/orders', 'key-aaaa-0007', { amount: 1 }, 1);
    const b = await post('/orders', 'key-aaaa-0007', { amount: 1 }, 2);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.headers['idempotent-replay']).toBeUndefined();
    expect(calls).toBe(2);
  });
});

describe('concurrent double submit', () => {
  test('five simultaneous requests with one key run the action exactly once', async () => {
    delayMs = 250;
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => post('/orders', 'key-race-0001')));
    expect(calls).toBe(1);
    const created = results.filter((r) => r.status === 201 && !r.headers['idempotent-replay']);
    expect(created).toHaveLength(1);
    for (const r of results) {
      if (r.status !== 201) {
        expect(r.status).toBe(409);
        expect(r.body.error.code).toBe('REQUEST_IN_PROGRESS');
      }
    }
    // After it finished, a retry gets the stored answer
    const retry = await post('/orders', 'key-race-0001');
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotent-replay']).toBe('true');
    expect(calls).toBe(1);
  });
});

describe('failures', () => {
  test('a 500 releases the key so the client can retry', async () => {
    failWith = 500;
    const a = await post('/orders', 'key-fail-0001');
    expect(a.status).toBe(500);
    expect(await db('idempotency_keys').where({ key: 'key-fail-0001' }).first()).toBeUndefined();
    failWith = null;
    const b = await post('/orders', 'key-fail-0001');
    expect(b.status).toBe(201);
    expect(calls).toBe(2);
  });

  test('a key still in progress answers 409', async () => {
    await db('idempotency_keys').insert({
      key: 'key-busy-0001', customer_id: 1, endpoint: 'POST /orders',
      request_hash: require('crypto').createHash('sha256').update('{"amount":10}').digest('hex'),
    });
    const res = await post('/orders', 'key-busy-0001');
    expect(res.status).toBe(409);
    expect(res.headers['retry-after']).toBe('1');
    expect(calls).toBe(0);
  });

  test('a key abandoned for over 60s can be taken over', async () => {
    await db('idempotency_keys').insert({
      key: 'key-dead-0001', customer_id: 1, endpoint: 'POST /orders',
      request_hash: require('crypto').createHash('sha256').update('{"amount":10}').digest('hex'),
      updated_at: db.raw("now() - interval '5 minutes'"),
    });
    const res = await post('/orders', 'key-dead-0001');
    expect(res.status).toBe(201);
    expect(calls).toBe(1);
  });
});

describe('wired into the real app', () => {
  test('a logged-in write with CSRF but no Idempotency-Key is rejected', async () => {
    const c = await loggedIn('asha@example.com');
    const res = await c.post('/api/anything', {}, { key: null });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  test('CSRF is checked before the key', async () => {
    const c = await loggedIn('asha@example.com');
    const res = await c.post('/api/anything', {}, { csrf: false, key: null });
    expect(res.status).toBe(403);
  });

  test('a write that is not logged in is 401', async () => {
    const c = new Client();
    await c.refreshCsrf();
    const res = await c.post('/api/anything', {});
    expect(res.status).toBe(401);
  });
});
