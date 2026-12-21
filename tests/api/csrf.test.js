const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');
const { csrfProtection, issueToken, createToken, isValidToken } = require('../../src/middleware/csrf');
const { errorHandler } = require('../../src/middleware/errorHandler');
const realApp = require('../../src/app');

// A tiny app with one write route behind the CSRF middleware
function makeApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.get('/token', (req, res) => res.json({ csrfToken: issueToken(res, req.cookies.session) }));
  app.use(csrfProtection);
  app.post('/write', (req, res) => res.json({ ok: true }));
  app.put('/write', (req, res) => res.json({ ok: true }));
  app.patch('/write', (req, res) => res.json({ ok: true }));
  app.delete('/write', (req, res) => res.json({ ok: true }));
  app.get('/read', (req, res) => res.json({ ok: true }));
  app.use(errorHandler);
  return app;
}

describe('CSRF protection', () => {
  test('GET /api/csrf-token returns a token and sets an httpOnly cookie', async () => {
    const res = await request(realApp).get('/api/csrf-token');
    expect(res.status).toBe(200);
    expect(res.body.csrfToken).toMatch(/^[0-9a-f]{64}\.[0-9a-f]{64}$/);
    const cookie = res.headers['set-cookie'].find((c) => c.startsWith('csrf_token='));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
  });

  test('reads need no token', async () => {
    expect((await request(makeApp()).get('/read')).status).toBe(200);
  });

  test.each(['post', 'put', 'patch', 'delete'])('%s without a token is rejected', async (method) => {
    const res = await request(makeApp())[method]('/write').send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_MISSING');
  });

  test('a write with a valid token works', async () => {
    const agent = request.agent(makeApp());
    const { body } = await agent.get('/token');
    const res = await agent.post('/write').set('X-CSRF-Token', body.csrfToken).send({});
    expect(res.status).toBe(200);
  });

  test('header without the cookie is rejected', async () => {
    const app = makeApp();
    const { body } = await request.agent(app).get('/token');
    const res = await request(app).post('/write').set('X-CSRF-Token', body.csrfToken).send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_MISSING');
  });

  test('cookie without the header is rejected', async () => {
    const agent = request.agent(makeApp());
    await agent.get('/token');
    const res = await agent.post('/write').send({});
    expect(res.status).toBe(403);
  });

  test('header that differs from the cookie is rejected', async () => {
    const agent = request.agent(makeApp());
    await agent.get('/token');
    const res = await agent.post('/write').set('X-CSRF-Token', createToken(undefined)).send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_INVALID');
  });

  test('a forged token (cookie and header match but not signed by us) is rejected', async () => {
    const forged = `${'a'.repeat(64)}.${'b'.repeat(64)}`;
    const res = await request(makeApp()).post('/write')
      .set('Cookie', `csrf_token=${forged}`).set('X-CSRF-Token', forged).send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_INVALID');
  });

  test('a token is tied to the session it was issued for', () => {
    const t = createToken('session-A');
    expect(isValidToken(t, 'session-A')).toBe(true);
    expect(isValidToken(t, 'session-B')).toBe(false);
    expect(isValidToken(t, undefined)).toBe(false);
  });

  test('a cross-site Origin is rejected even with a valid token', async () => {
    const agent = request.agent(makeApp());
    const { body } = await agent.get('/token');
    const res = await agent.post('/write').set('X-CSRF-Token', body.csrfToken)
      .set('Origin', 'https://evil.example').send({});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_ORIGIN');
  });

  test('a same-origin Origin is accepted', async () => {
    const agent = request.agent(makeApp());
    const { body } = await agent.get('/token');
    const res = await agent.post('/write').set('X-CSRF-Token', body.csrfToken)
      .set('Host', 'api.test').set('Origin', 'http://api.test').send({});
    expect(res.status).toBe(200);
  });

  test('the real app rejects writes under /api without a token', async () => {
    const res = await request(realApp).post('/api/anything').send({});
    expect(res.status).toBe(403);
  });
});
