const { loggedIn, resetDb, db } = require('../helpers');

let asha; let rohan; let ids;
beforeAll(async () => {
  await resetDb();
  asha = await loggedIn('asha@example.com');
  rohan = await loggedIn('rohan@example.com');
  const rows = await db('products').select('id', 'sku');
  ids = Object.fromEntries(rows.map((r) => [r.sku, r.id]));
});
afterAll(() => db.destroy());

describe('viewing the cart', () => {
  test('shows seeded items with GST worked out', async () => {
    const { body } = await asha.get('/api/cart');
    expect(body.cart.items).toHaveLength(2);
    const books = body.cart.items.find((i) => i.sku === 'BOOK-SET-01');
    expect(books).toMatchObject({ quantity: 10, taxableValue: '4500.00', tax: '0.00', lineTotal: '4500.00' });
    const notebooks = body.cart.items.find((i) => i.sku === 'NOTE-PK-12');
    expect(notebooks).toMatchObject({ quantity: 5, taxableValue: '1500.00', tax: '180.00', lineTotal: '1680.00' });
    expect(body.cart).toMatchObject({ subtotal: '6000.00', taxTotal: '180.00', grandTotal: '6180.00' });
  });

  test('a customer with no cart sees an empty one', async () => {
    const { body } = await (await loggedIn('accounts@brightfuture.example')).get('/api/cart');
    expect(body.cart).toMatchObject({ id: null, items: [], grandTotal: '0.00' });
  });

  test('carts are private to their owner', async () => {
    const a = (await asha.get('/api/cart')).body.cart;
    const r = (await rohan.get('/api/cart')).body.cart;
    expect(a.id).not.toBe(r.id);
    expect(r.items.map((i) => i.sku)).toEqual(['UNIF-SET-01', 'LAMP-SOL-01']);
  });
});

describe('changing the cart', () => {
  test('adding the same product again increases the quantity', async () => {
    const res = await asha.post('/api/cart/items', { productId: ids['NOTE-PK-12'], quantity: 2 });
    expect(res.status).toBe(200);
    expect(res.body.cart.items.find((i) => i.sku === 'NOTE-PK-12').quantity).toBe(7);
    expect(res.body.cart.items).toHaveLength(2); // still two lines, not three
  });

  test('adding a new product creates a line', async () => {
    const res = await asha.post('/api/cart/items', { productId: ids['BAG-SCH-01'], quantity: 1 });
    expect(res.body.cart.items).toHaveLength(3);
  });

  test('first add creates the cart for a new customer', async () => {
    const c = await loggedIn('accounts@brightfuture.example');
    const res = await c.post('/api/cart/items', { productId: ids['LAMP-SOL-01'], quantity: 1 });
    expect(res.body.cart.id).not.toBeNull();
    expect(res.body.cart.grandTotal).toBe('1416.00'); // 1200 + 18%
  });

  test('set quantity with PATCH', async () => {
    const res = await asha.patch(`/api/cart/items/${ids['BAG-SCH-01']}`, { quantity: 3 });
    expect(res.body.cart.items.find((i) => i.sku === 'BAG-SCH-01').quantity).toBe(3);
  });

  test('remove a line', async () => {
    const res = await asha.delete(`/api/cart/items/${ids['BAG-SCH-01']}`);
    expect(res.body.cart.items.find((i) => i.sku === 'BAG-SCH-01')).toBeUndefined();
  });

  test('removing or updating a line that is not there is a 404', async () => {
    expect((await asha.delete(`/api/cart/items/${ids['BAG-SCH-01']}`)).status).toBe(404);
    expect((await asha.patch(`/api/cart/items/${ids['BAG-SCH-01']}`, { quantity: 1 })).status).toBe(404);
  });

  test('clear the whole cart', async () => {
    const c = await loggedIn('rohan@example.com');
    const res = await c.delete('/api/cart');
    expect(res.body.cart.items).toEqual([]);
  });
});

describe('cart validation', () => {
  test.each([
    ['zero quantity', { productId: 1, quantity: 0 }],
    ['negative quantity', { productId: 1, quantity: -2 }],
    ['fractional quantity', { productId: 1, quantity: 1.5 }],
    ['string quantity', { productId: 1, quantity: '2' }],
    ['huge quantity', { productId: 1, quantity: 100000 }],
    ['missing product', { quantity: 1 }],
    ['unknown field', { productId: 1, quantity: 1, price: 1 }],
  ])('rejects %s', async (_l, body) => {
    const res = await asha.post('/api/cart/items', body);
    expect(res.status).toBe(400);
  });

  test('an unknown product is 404', async () => {
    expect((await asha.post('/api/cart/items', { productId: 99999, quantity: 1 })).status).toBe(404);
  });

  test('an inactive product cannot be added', async () => {
    await db('products').where({ id: ids['WORKSHOP-01'] }).update({ is_active: false });
    expect((await asha.post('/api/cart/items', { productId: ids['WORKSHOP-01'], quantity: 1 })).status).toBe(404);
    await db('products').where({ id: ids['WORKSHOP-01'] }).update({ is_active: true });
  });

  test('repeated adds cannot push a line past the limit', async () => {
    const c = await loggedIn('accounts@brightfuture.example');
    await c.post('/api/cart/items', { productId: ids['BOOK-SET-01'], quantity: 900 });
    const res = await c.post('/api/cart/items', { productId: ids['BOOK-SET-01'], quantity: 200 });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('QUANTITY_LIMIT');
    const cart = (await c.get('/api/cart')).body.cart;
    expect(cart.items.find((i) => i.sku === 'BOOK-SET-01').quantity).toBe(900); // rolled back
  });
});

describe('double submission on the cart', () => {
  test('the same add sent twice with one key adds once', async () => {
    const c = await loggedIn('rohan@example.com');
    const before = (await c.get('/api/cart')).body.cart.items.find((i) => i.sku === 'NOTE-PK-12')?.quantity || 0;
    const body = { productId: ids['NOTE-PK-12'], quantity: 4 };
    const [a, b] = [await c.post('/api/cart/items', body, { key: 'cart-add-key-1' }),
      await c.post('/api/cart/items', body, { key: 'cart-add-key-1' })];
    expect(b.headers['idempotent-replay']).toBe('true');
    expect(b.body).toEqual(a.body);
    const after = (await c.get('/api/cart')).body.cart.items.find((i) => i.sku === 'NOTE-PK-12').quantity;
    expect(after).toBe(before + 4);
  });

  test('a new key is a new add', async () => {
    const c = await loggedIn('rohan@example.com');
    const q = () => c.get('/api/cart').then((r) => r.body.cart.items.find((i) => i.sku === 'NOTE-PK-12').quantity);
    const before = await q();
    await c.post('/api/cart/items', { productId: ids['NOTE-PK-12'], quantity: 1 });
    expect(await q()).toBe(before + 1);
  });

  test('every cart write needs a CSRF token', async () => {
    const res = await asha.post('/api/cart/items', { productId: ids['NOTE-PK-12'], quantity: 1 }, { csrf: false });
    expect(res.status).toBe(403);
  });
});
