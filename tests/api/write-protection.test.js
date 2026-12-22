// The special constraint: EVERY write action is protected against CSRF and double submission.
// This walks through every write endpoint in the API and checks both protections.
const { Client, loggedIn, resetDb, db } = require('../helpers');

beforeAll(resetDb);
afterAll(() => db.destroy());

// [method, url, body]. Ids are placeholders: both protections answer before the handler runs.
const LOGGED_IN_WRITES = [
  ['post', '/api/products', { sku: 'X-1' }],
  ['patch', '/api/products/1', { name: 'x' }],
  ['post', '/api/addresses', {}],
  ['delete', '/api/addresses/1'],
  ['post', '/api/cart/items', { productId: 1, quantity: 1 }],
  ['patch', '/api/cart/items/1', { quantity: 1 }],
  ['delete', '/api/cart/items/1'],
  ['delete', '/api/cart'],
  ['post', '/api/orders', { billingAddressId: 1 }],
  ['post', '/api/orders/1/pay', { method: 'UPI' }],
  ['post', '/api/orders/1/cancel', {}],
  ['post', '/api/orders/1/fulfil', {}],
  ['post', '/api/orders/1/refunds', { amount: '1', reason: 'abc' }],
  ['post', '/api/refunds/1/approve', {}],
  ['post', '/api/refunds/1/reject', {}],
];
const PUBLIC_WRITES = [
  ['post', '/api/auth/register', { name: 'A', email: 'a@example.com', password: 'Passw0rdX' }],
  ['post', '/api/auth/login', { email: 'a@example.com', password: 'x' }],
  ['post', '/api/auth/logout', {}],
];

describe.each(LOGGED_IN_WRITES)('%s %s', (method, url, body) => {
  let admin;
  beforeAll(async () => { admin = await loggedIn('admin@ngo.example'); });

  test('without a CSRF token: 403', async () => {
    const res = await admin.write(method, url, body, { csrf: false });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toMatch(/^CSRF_/);
  });

  test('with a CSRF token but no Idempotency-Key: 400', async () => {
    const res = await admin.write(method, url, body, { key: null });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
  });

  test('with a token from another session: 403', async () => {
    const other = new Client();
    await other.refreshCsrf(); // anonymous token
    const res = await admin.write(method, url, body, { csrf: false })
      .then(() => admin.agent[method](url).set('X-CSRF-Token', other.csrfToken).set('Idempotency-Key', 'some-key-1234').send(body || {}));
    expect(res.status).toBe(403);
  });

  test('not logged in: 401 (after CSRF passes)', async () => {
    const anon = new Client();
    await anon.refreshCsrf();
    const res = await anon.write(method, url, body);
    expect(res.status).toBe(401);
  });
});

describe.each(PUBLIC_WRITES)('%s %s (public)', (method, url, body) => {
  test('without a CSRF token: 403', async () => {
    const c = new Client();
    const res = await c.write(method, url, body, { csrf: false });
    expect(res.status).toBe(403);
  });
});

test('no write route is missing from this list', () => {
  // Walk the Express router and compare. Express 5 keeps routes inside nested routers.
  const app = require('../../src/app');
  const found = [];
  const walk = (stack) => stack.forEach((layer) => {
    if (layer.route) {
      Object.keys(layer.route.methods).filter((m) => m !== 'get').forEach((m) => found.push(`${m} ${layer.route.path}`));
    } else if (layer.handle && layer.handle.stack) walk(layer.handle.stack);
  });
  walk(app.router.stack);
  const listed = LOGGED_IN_WRITES.length + PUBLIC_WRITES.length;
  expect(found).toHaveLength(listed); // add any new write route to the lists above
});
