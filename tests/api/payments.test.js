const { loggedIn, resetDb, db } = require('../helpers');

let asha; let rohan; let admin; let addr; let rAddr; let ids;
beforeAll(async () => {
  await resetDb();
  asha = await loggedIn('asha@example.com');
  rohan = await loggedIn('rohan@example.com');
  admin = await loggedIn('admin@ngo.example');
  addr = (await asha.get('/api/addresses')).body.addresses[0].id;
  rAddr = (await rohan.get('/api/addresses')).body.addresses[0].id;
  ids = Object.fromEntries((await db('products').select('id', 'sku')).map((r) => [r.sku, r.id]));
});
afterAll(() => db.destroy());

// puts something in the cart and checks out; returns the order id
async function placeOrder(client, addressId, sku = 'NOTE-PK-12', quantity = 5) {
  await client.post('/api/cart/items', { productId: ids[sku], quantity });
  const res = await client.post('/api/orders', { billingAddressId: addressId });
  return res.body.order;
}

describe('paying for an order', () => {
  let order;
  test('payment marks the order PAID and issues an invoice in one step', async () => {
    order = (await asha.post('/api/orders', { billingAddressId: addr })).body.order; // seeded cart: 6180.00
    const res = await asha.post(`/api/orders/${order.id}/pay`, { method: 'UPI', providerRef: 'UPI-REF-0001' });
    expect(res.status).toBe(200);
    const o = res.body.order;
    expect(o.status).toBe('PAID');
    expect(o.payments).toEqual([expect.objectContaining({ amount: '6180.00', method: 'UPI', providerRef: 'UPI-REF-0001', status: 'SUCCESS' })]);
    expect(o.invoice.invoiceNo).toMatch(/^INV\/26-27\/\d{6}$/);
    expect(o.invoice.total).toBe('6180.00');
    expect(o.history.map((h) => h.toStatus)).toEqual(['CREATED', 'PAID']);
  });

  test('the invoice is readable and matches the order', async () => {
    const inv = (await asha.get(`/api/orders/${order.id}/invoice`)).body.invoice;
    expect(inv).toMatchObject({ supplyType: 'INTRA', cgst: '90.00', sgst: '90.00', igst: '0.00', total: '6180.00' });
  });

  test('paying again is a 409 and nothing is duplicated', async () => {
    const res = await asha.post(`/api/orders/${order.id}/pay`, { method: 'UPI' });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('INVALID_TRANSITION');
    expect(await db('payments').where({ order_id: order.id })).toHaveLength(1);
    expect(await db('invoices').where({ order_id: order.id })).toHaveLength(1);
  });

  test('admin then fulfils the paid order', async () => {
    const res = await admin.post(`/api/orders/${order.id}/fulfil`, {});
    expect(res.status).toBe(200);
    expect(res.body.order.status).toBe('FULFILLED');
  });

  test('a paid order can no longer be cancelled', async () => {
    const res = await asha.post(`/api/orders/${order.id}/cancel`, {});
    expect(res.status).toBe(409);
  });
});

describe('inter-state payment', () => {
  test('IGST invoice for a buyer in another state', async () => {
    const o = await placeOrder(rohan, rAddr, 'LAMP-SOL-01', 1); // + 4 uniforms from seeded cart
    const res = await rohan.post(`/api/orders/${o.id}/pay`, { method: 'CARD' });
    const inv = (await rohan.get(`/api/orders/${o.id}/invoice`)).body.invoice;
    expect(res.body.order.status).toBe('PAID');
    expect(inv).toMatchObject({ supplyType: 'INTER', cgst: '0.00', sgst: '0.00', placeOfSupply: '27' });
    expect(Number(inv.igst)).toBeGreaterThan(0);
  });
});

describe('payment rules', () => {
  test('cancelled orders cannot be paid', async () => {
    const o = await placeOrder(asha, addr, 'BAG-SCH-01', 1);
    await asha.post(`/api/orders/${o.id}/cancel`, {});
    const res = await asha.post(`/api/orders/${o.id}/pay`, { method: 'UPI' });
    expect(res.status).toBe(409);
    expect(await db('payments').where({ order_id: o.id })).toHaveLength(0);
  });

  test('another customer cannot pay for my order, admin can record a payment', async () => {
    const o = await placeOrder(asha, addr, 'BAG-SCH-01', 1);
    expect((await rohan.post(`/api/orders/${o.id}/pay`, { method: 'UPI' })).status).toBe(404);
    expect((await admin.post(`/api/orders/${o.id}/pay`, { method: 'CASH' })).status).toBe(200);
  });

  test.each([
    ['unknown method', { method: 'BITCOIN' }],
    ['missing method', {}],
    ['short reference', { method: 'UPI', providerRef: 'abc' }],
    ['amount in the body (the server decides the amount)', { method: 'UPI', amount: 1 }],
  ])('rejects %s', async (_l, body) => {
    const o = await placeOrder(asha, addr, 'BAG-SCH-01', 1);
    expect((await asha.post(`/api/orders/${o.id}/pay`, body)).status).toBe(400);
  });

  test('a reused provider reference fails cleanly: order stays unpaid, no invoice number burned', async () => {
    const a = await placeOrder(asha, addr, 'BAG-SCH-01', 1);
    const b = await placeOrder(asha, addr, 'BAG-SCH-01', 2);
    expect((await asha.post(`/api/orders/${a.id}/pay`, { method: 'UPI', providerRef: 'DUP-REF-0001' })).status).toBe(200);
    const seqBefore = (await db('invoice_sequences').where({ series_prefix: 'INV' }).first()).last_number;
    const res = await asha.post(`/api/orders/${b.id}/pay`, { method: 'UPI', providerRef: 'DUP-REF-0001' });
    expect(res.status).toBe(409);
    expect((await asha.get(`/api/orders/${b.id}`)).body.order.status).toBe('CREATED');
    expect(await db('invoices').where({ order_id: b.id })).toHaveLength(0);
    expect((await db('invoice_sequences').where({ series_prefix: 'INV' }).first()).last_number).toBe(seqBefore);
  });
});

describe('double submission when paying', () => {
  test('the same request with the same key twice charges once', async () => {
    const o = await placeOrder(asha, addr, 'BAG-SCH-01', 1);
    const first = await asha.post(`/api/orders/${o.id}/pay`, { method: 'UPI' }, { key: 'pay-same-key-01' });
    const second = await asha.post(`/api/orders/${o.id}/pay`, { method: 'UPI' }, { key: 'pay-same-key-01' });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(second.body).toEqual(first.body);
    expect(await db('payments').where({ order_id: o.id })).toHaveLength(1);
  });

  test('ten parallel pay clicks (different keys) make one payment and one invoice', async () => {
    const o = await placeOrder(asha, addr, 'BAG-SCH-01', 3);
    const results = await Promise.all(Array.from({ length: 10 }, () => asha.post(`/api/orders/${o.id}/pay`, { method: 'UPI' })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'INVALID_TRANSITION')).toBe(true);
    expect(await db('payments').where({ order_id: o.id })).toHaveLength(1);
    expect(await db('invoices').where({ order_id: o.id })).toHaveLength(1);
    expect(await db('order_status_history').where({ order_id: o.id, to_status: 'PAID' })).toHaveLength(1);
  });

  test('payment writes need CSRF and an idempotency key', async () => {
    const o = await placeOrder(asha, addr, 'BAG-SCH-01', 1);
    expect((await asha.post(`/api/orders/${o.id}/pay`, { method: 'UPI' }, { csrf: false })).status).toBe(403);
    expect((await asha.post(`/api/orders/${o.id}/pay`, { method: 'UPI' }, { key: null })).status).toBe(400);
  });
});

describe('invoice numbers across many orders', () => {
  test('invoices for different customers share one gap-free series', async () => {
    const sequence = [];
    for (let i = 0; i < 4; i++) {
      const c = i % 2 ? rohan : asha;
      const a = i % 2 ? rAddr : addr;
      const o = await placeOrder(c, a, 'BAG-SCH-01', 1); // eslint-disable-line no-await-in-loop
      const res = await c.post(`/api/orders/${o.id}/pay`, { method: 'UPI' }); // eslint-disable-line no-await-in-loop
      sequence.push(Number(res.body.order.invoice.invoiceNo.split('/')[2]));
    }
    expect(sequence).toEqual([sequence[0], sequence[0] + 1, sequence[0] + 2, sequence[0] + 3]);
  });
});
