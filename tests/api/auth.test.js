const { Client, loggedIn, resetDb, db } = require('../helpers');

beforeAll(resetDb);
afterAll(() => db.destroy());

const newUser = (over = {}) => ({
  name: 'Meera Shah', email: 'meera@example.com', password: 'Secret123', ...over,
});

describe('registration', () => {
  test('creates a customer and never returns the password hash', async () => {
    const c = new Client();
    await c.refreshCsrf();
    const res = await c.post('/api/auth/register', newUser());
    expect(res.status).toBe(201);
    expect(res.body.user).toMatchObject({ email: 'meera@example.com', role: 'CUSTOMER' });
    expect(JSON.stringify(res.body)).not.toMatch(/hash|Secret123/i);
    const row = await db('customers').where({ email: 'meera@example.com' }).first();
    expect(row.password_hash).not.toBe('Secret123');
    expect(row.password_hash).toMatch(/^\$2[aby]\$/);
  });

  test('cannot pick the ADMIN role', async () => {
    const c = new Client();
    await c.refreshCsrf();
    const res = await c.post('/api/auth/register', newUser({ email: 'sneaky@example.com', role: 'ADMIN' }));
    expect(res.status).toBe(400);
    expect(await db('customers').where({ email: 'sneaky@example.com' }).first()).toBeUndefined();
  });

  test('a duplicate email is a 409, even when submitted twice at once', async () => {
    const c = new Client();
    await c.refreshCsrf();
    const body = newUser({ email: 'twice@example.com' });
    const results = await Promise.all([c.post('/api/auth/register', body), c.post('/api/auth/register', body)]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(Number((await db('customers').where({ email: 'twice@example.com' }).count())[0].count)).toBe(1);
  });

  test.each([
    ['short password', { password: 'a1' }],
    ['password without a digit', { password: 'abcdefghij' }],
    ['bad email', { email: 'nope' }],
    ['bad phone', { phone: '123' }],
    ['bad GSTIN', { gstin: 'XYZ' }],
    ['missing name', { name: '' }],
  ])('rejects %s', async (_label, over) => {
    const c = new Client();
    await c.refreshCsrf();
    const res = await c.post('/api/auth/register', newUser({ email: 'v@example.com', ...over }));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('registration without a CSRF token is rejected', async () => {
    const c = new Client();
    const res = await c.post('/api/auth/register', newUser({ email: 'nocsrf@example.com' }), { csrf: false });
    expect(res.status).toBe(403);
  });
});

describe('login and session', () => {
  test('login sets an httpOnly session cookie and /me works', async () => {
    const c = new Client();
    const res = await c.login('asha@example.com');
    const cookie = res.headers['set-cookie'].find((x) => x.startsWith('session='));
    expect(cookie).toMatch(/HttpOnly/i);
    const me = await c.get('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe('asha@example.com');
  });

  test('wrong password and unknown email give the same 401', async () => {
    const c = new Client();
    await c.refreshCsrf();
    const a = await c.post('/api/auth/login', { email: 'asha@example.com', password: 'WrongPass1' });
    const b = await c.post('/api/auth/login', { email: 'ghost@example.com', password: 'WrongPass1' });
    expect(a.status).toBe(401);
    expect(b.status).toBe(401);
    expect(a.body.error.message).toBe(b.body.error.message);
  });

  test('/me without logging in is 401', async () => {
    const res = await new Client().get('/api/auth/me');
    expect(res.status).toBe(401);
  });

  test('a tampered session cookie is rejected', async () => {
    const c = new Client();
    const res = await c.agent.get('/api/auth/me').set('Cookie', 'session=abc.def.ghi');
    expect(res.status).toBe(401);
  });

  test('the CSRF token from before login stops working after login', async () => {
    const c = new Client();
    await c.refreshCsrf();
    const before = c.csrfToken;
    await c.login('asha@example.com');
    c.csrfToken = before; // reuse the old anonymous token
    const res = await c.post('/api/auth/logout', {});
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('CSRF_INVALID');
  });

  test('logout clears the session', async () => {
    const c = await loggedIn('asha@example.com');
    const out = await c.post('/api/auth/logout', {});
    expect(out.status).toBe(200);
    c.csrfToken = out.body.csrfToken;
    expect((await c.get('/api/auth/me')).status).toBe(401);
  });

  test('a deleted account loses access immediately', async () => {
    const c = new Client();
    await c.refreshCsrf();
    await c.post('/api/auth/register', newUser({ email: 'gone@example.com' }));
    await c.login('gone@example.com', 'Secret123');
    await db('customers').where({ email: 'gone@example.com' }).del();
    expect((await c.get('/api/auth/me')).status).toBe(401);
  });
});
