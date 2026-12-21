const { loggedIn, resetDb, db } = require('../helpers');

let asha; let rohan; let admin; let ashaAddr; let rohanAddr; let ids;
beforeAll(async () => {
  await resetDb();
  asha = await loggedIn('asha@example.com');
  rohan = await loggedIn('rohan@example.com');
  admin = await loggedIn('admin@ngo.example');
  ashaAddr = (await asha.get('/api/addresses')).body.addresses[0].id;
  rohanAddr = (await rohan.get('/api/addresses')).body.addresses[0].id;
  ids = Object.fromEntries((await db('products').select('id', 'sku')).map((r) => [r.sku, r.id]));
});
afterAll(() => db.destroy());

let ashaOrder;
describe('checkout', () => {
  test('turns the cart into an order with a GST breakdown', async () => {
    const res = await asha.post('/api/orders', { billingAddressId: ashaAddr });
    expect(res.status).toBe(201);
    const o = res.body.order;
    ashaOrder = o;
    expect(o).toMatchObject({
      status: 'CREATED', placeOfSupply: '24', subtotal: '6000.00', taxTotal: '180.00', grandTotal: '6180.00',
    });
    expect(o.orderNo).toBe(`ORD-${String(o.id).padStart(6, '0')}`);
    expect(o.items).toHaveLength(2);
    expect(o.items.find((i) => i.sku === 'NOTE-PK-12')).toMatchObject({
      quantity: 5, unitPrice: '300.00', hsnSac: '4820', gstRate: '12.00', taxableValue: '1500.00',
    });
    expect(o.history).toEqual([expect.objectContaining({ fromStatus: null, toStatus: 'CREATED' })]);
  });

  test('the cart is used up: a second checkout fails, and the cart view is empty', async () => {
    const again = await asha.post('/api/orders', { billingAddressId: ashaAddr });
    expect(again.status).toBe(422);
    expect(again.body.error.code).toBe('CART_EMPTY');
    expect((await asha.get('/api/cart')).body.cart.items).toEqual([]);
    const cust = await db('customers').where({ email: 'asha@example.com' }).first();
    expect((await db('carts').where({ customer_id: cust.id, status: 'CHECKED_OUT' })).length).toBe(1);
  });

  test('order totals equal the sum of the lines (nothing is invented)', async () => {
    const o = await db('orders').where({ id: ashaOrder.id }).first();
    const items = await db('order_items').where({ order_id: o.id });
    const taxable = items.reduce((s, i) => s + Math.round(Number(i.taxable_value) * 100), 0);
    expect(taxable).toBe(Math.round(Number(o.subtotal) * 100));
  });

  test('later price changes do not alter the order (snapshot)', async () => {
    await db('products').where({ id: ids['NOTE-PK-12'] }).update({ unit_price: 999, gst_rate: 28 });
    const res = await asha.get(`/api/orders/${ashaOrder.id}`);
    expect(res.body.order.items.find((i) => i.sku === 'NOTE-PK-12')).toMatchObject({ unitPrice: '300.00', gstRate: '12.00' });
    expect(res.body.order.grandTotal).toBe('6180.00');
    await db('products').where({ id: ids['NOTE-PK-12'] }).update({ unit_price: 300, gst_rate: 12 });
  });

  test('an inter-state buyer gets place of supply from their address', async () => {
    const res = await rohan.post('/api/orders', { billingAddressId: rohanAddr });
    expect(res.body.order.placeOfSupply).toBe('27');
    // 4 uniforms @850 5% + 2 lamps @1200 18%
    expect(res.body.order).toMatchObject({ subtotal: '5800.00', taxTotal: '602.00', grandTotal: '6402.00' });
  });

  test('an unknown or someone else\'s billing address is a 404 and the cart survives', async () => {
    await asha.post('/api/cart/items', { productId: ids['BOOK-SET-01'], quantity: 1 });
    expect((await asha.post('/api/orders', { billingAddressId: rohanAddr })).status).toBe(404);
    expect((await asha.post('/api/orders', { billingAddressId: 99999 })).status).toBe(404);
    expect((await asha.get('/api/cart')).body.cart.items).toHaveLength(1);
  });

  test('a cart with a deactivated product cannot be checked out', async () => {
    await db('products').where({ id: ids['BOOK-SET-01'] }).update({ is_active: false });
    const res = await asha.post('/api/orders', { billingAddressId: ashaAddr });
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PRODUCT_UNAVAILABLE');
    expect(res.body.error.details.skus).toEqual(['BOOK-SET-01']);
    await db('products').where({ id: ids['BOOK-SET-01'] }).update({ is_active: true });
  });

  test('validation: billingAddressId is required', async () => {
    expect((await asha.post('/api/orders', {})).status).toBe(400);
    expect((await asha.post('/api/orders', { billingAddressId: 'abc' })).status).toBe(400);
  });
});

describe('double submission at checkout', () => {
  test('five parallel submits with the SAME key create one order', async () => {
    const c = await loggedIn('accounts@brightfuture.example');
    const addr = (await c.get('/api/addresses')).body.addresses[0].id;
    await c.post('/api/cart/items', { productId: ids['LAMP-SOL-01'], quantity: 1 });
    const before = Number((await db('orders').where({ customer_id: (await db('customers').where({ email: 'accounts@brightfuture.example' }).first()).id }).count())[0].count);
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => c.post('/api/orders', { billingAddressId: addr }, { key: 'checkout-same-key-1' })));
    const after = Number((await db('orders').where({ customer_id: (await db('customers').where({ email: 'accounts@brightfuture.example' }).first()).id }).count())[0].count);
    expect(after - before).toBe(1);
    expect(results.filter((r) => r.status === 201 && !r.headers['idempotent-replay'])).toHaveLength(1);
  });

  test('five parallel submits with DIFFERENT keys still create one order (cart lock)', async () => {
    const c = await loggedIn('asha@example.com');
    await db('products').where({ id: ids['BOOK-SET-01'] }).update({ is_active: true });
    await c.post('/api/cart/items', { productId: ids['BAG-SCH-01'], quantity: 1 });
    const cust = await db('customers').where({ email: 'asha@example.com' }).first();
    const before = Number((await db('orders').where({ customer_id: cust.id }).count())[0].count);
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => c.post('/api/orders', { billingAddressId: ashaAddr })));
    const after = Number((await db('orders').where({ customer_id: cust.id }).count())[0].count);
    expect(after - before).toBe(1);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 422).every((r) => r.body.error.code === 'CART_EMPTY')).toBe(true);
  });
});

describe('reading and changing orders', () => {
  test('customers list only their own orders; admin sees all', async () => {
    const mine = await rohan.get('/api/orders');
    expect(mine.body.orders.every((o) => o.customerId === (mine.body.orders[0].customerId))).toBe(true);
    const all = await admin.get('/api/orders');
    expect(all.body.total).toBeGreaterThan(mine.body.total);
  });

  test('another customer\'s order is a 404, admin can open it', async () => {
    expect((await rohan.get(`/api/orders/${ashaOrder.id}`)).status).toBe(404);
    expect((await admin.get(`/api/orders/${ashaOrder.id}`)).status).toBe(200);
  });

  test('filter by status and paginate', async () => {
    const res = await admin.get('/api/orders?status=CREATED&limit=1&offset=0');
    expect(res.body.orders).toHaveLength(1);
    expect(res.body.orders[0].status).toBe('CREATED');
    expect((await admin.get('/api/orders?status=SHIPPED')).status).toBe(400);
    expect((await admin.get('/api/orders?limit=1000')).status).toBe(400);
  });

  test('the owner can cancel an unpaid order; a second cancel is a 409', async () => {
    const res = await asha.post(`/api/orders/${ashaOrder.id}/cancel`, { reason: 'Changed my mind' });
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('CANCELLED');
    expect(res.body.order.history.at(-1)).toMatchObject({ fromStatus: 'CREATED', toStatus: 'CANCELLED', reason: 'Changed my mind' });
    const again = await asha.post(`/api/orders/${ashaOrder.id}/cancel`, {});
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('INVALID_TRANSITION');
  });

  test('you cannot cancel someone else\'s order', async () => {
    const rohanOrder = (await rohan.get('/api/orders')).body.orders[0];
    expect((await asha.post(`/api/orders/${rohanOrder.id}/cancel`, {})).status).toBe(404);
  });

  test('only admins fulfil, and only paid orders', async () => {
    const rohanOrder = (await rohan.get('/api/orders')).body.orders[0];
    expect((await rohan.post(`/api/orders/${rohanOrder.id}/fulfil`, {})).status).toBe(403);
    const res = await admin.post(`/api/orders/${rohanOrder.id}/fulfil`, {});
    expect(res.status).toBe(409); // still CREATED: not paid yet
    expect(res.body.error.details).toMatchObject({ from: 'CREATED', to: 'FULFILLED' });
  });
});
