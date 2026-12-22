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

const paise = (x) => Math.round(Number(x) * 100);

// Empty cart -> add -> checkout -> pay. Returns the paid order.
async function paidOrder(client, addressId, sku, qty) {
  await client.delete('/api/cart');
  await client.post('/api/cart/items', { productId: ids[sku], quantity: qty });
  const o = (await client.post('/api/orders', { billingAddressId: addressId })).body.order;
  return (await client.post(`/api/orders/${o.id}/pay`, { method: 'UPI' })).body.order;
}
const request = (client, orderId, amount, reason = 'Workshop cancelled', opts) =>
  client.post(`/api/orders/${orderId}/refunds`, { amount, reason }, opts);
const status = async (client, orderId) => (await client.get(`/api/orders/${orderId}`)).body.order.status;

describe('requesting a refund', () => {
  test('a partial refund request waits for approval and parks the order in REFUND_PENDING', async () => {
    const order = await paidOrder(asha, addr, 'WORKSHOP-01', 1); // 2500 + 18% = 2950.00
    expect(order.grandTotal).toBe('2950.00');
    const res = await request(asha, order.id, '1475.00');
    expect(res.status).toBe(201);
    expect(res.body.refund).toMatchObject({ amount: '1475.00', status: 'PENDING', creditNote: null, orderStatus: 'REFUND_PENDING' });
    expect(await status(asha, order.id)).toBe('REFUND_PENDING');
  });

  test('cannot refund an unpaid, cancelled or unknown order', async () => {
    await asha.delete('/api/cart');
    await asha.post('/api/cart/items', { productId: ids['BAG-SCH-01'], quantity: 1 });
    const unpaid = (await asha.post('/api/orders', { billingAddressId: addr })).body.order;
    expect((await request(asha, unpaid.id, '10.00')).status).toBe(409);
    await asha.post(`/api/orders/${unpaid.id}/cancel`, {});
    expect((await request(asha, unpaid.id, '10.00')).status).toBe(409);
    expect((await request(asha, 99999, '10.00')).status).toBe(404);
  });

  test('cannot refund more than was paid', async () => {
    const order = await paidOrder(asha, addr, 'BAG-SCH-01', 1); // 826.00
    const res = await request(asha, order.id, '826.01');
    expect(res.status).toBe(422);
    expect(res.body.error).toMatchObject({ code: 'REFUND_EXCEEDS_PAID', details: { requested: '826.01', refundable: '826.00' } });
    expect(await status(asha, order.id)).toBe('PAID'); // rolled back
    expect(await db('refunds').where({ order_id: order.id })).toHaveLength(0);
  });

  test('only one refund can wait at a time', async () => {
    const order = await paidOrder(asha, addr, 'BAG-SCH-01', 2);
    expect((await request(asha, order.id, '100.00')).status).toBe(201);
    const second = await request(asha, order.id, '50.00');
    expect(second.status).toBe(409);
    expect(second.body.error.code).toBe('INVALID_TRANSITION');
  });

  test.each([
    ['zero', { amount: '0', reason: 'Because' }],
    ['negative', { amount: '-5', reason: 'Because' }],
    ['three decimals', { amount: '1.234', reason: 'Because' }],
    ['no reason', { amount: '10' }],
    ['too-short reason', { amount: '10', reason: 'x' }],
    ['unknown field', { amount: '10', reason: 'Because', status: 'COMPLETED' }],
  ])('rejects %s', async (_l, body) => {
    const order = await paidOrder(asha, addr, 'BAG-SCH-01', 1);
    expect((await asha.post(`/api/orders/${order.id}/refunds`, body)).status).toBe(400);
  });

  test('another customer cannot request a refund on my order; admin can', async () => {
    const order = await paidOrder(asha, addr, 'BAG-SCH-01', 1);
    expect((await request(rohan, order.id, '10.00')).status).toBe(404);
    expect((await request(admin, order.id, '10.00')).status).toBe(201);
  });
});

describe('approving refunds and credit notes', () => {
  let order; let r1; let r2;
  test('first half: credit note reverses half of each tax part', async () => {
    order = await paidOrder(asha, addr, 'WORKSHOP-01', 1); // taxable 2500, CGST 225, SGST 225
    r1 = (await request(asha, order.id, '1475.00')).body.refund;
    const res = await admin.post(`/api/refunds/${r1.id}/approve`, {});
    expect(res.status).toBe(200);
    expect(res.body.refund).toMatchObject({ status: 'COMPLETED', orderStatus: 'PARTIALLY_REFUNDED' });
    const cn = (await asha.get(`/api/credit-notes/${res.body.refund.creditNote.id}`)).body.creditNote;
    expect(cn).toMatchObject({
      taxableValue: '1250.00', cgst: '112.50', sgst: '112.50', igst: '0.00', total: '1475.00', supplyType: 'INTRA', reason: 'Workshop cancelled',
    });
    expect(cn.creditNoteNo).toMatch(/^CN\/26-27\/\d{6}$/);
    expect(cn.creditNoteNo.length).toBeLessThanOrEqual(16);
  });

  test('second half (the rest): order becomes REFUNDED and credit notes add up to the invoice exactly', async () => {
    r2 = (await request(asha, order.id, '1475.00')).body.refund;
    const res = await admin.post(`/api/refunds/${r2.id}/approve`, {});
    expect(res.body.refund.orderStatus).toBe('REFUNDED');
    const inv = await db('invoices').where({ order_id: order.id }).first();
    const notes = await db('credit_notes').where({ invoice_id: inv.id });
    expect(notes).toHaveLength(2);
    const sum = (k) => notes.reduce((s, n) => s + paise(n[k]), 0);
    expect(sum('taxable_value')).toBe(paise(inv.taxable_total));
    expect(sum('cgst')).toBe(paise(inv.cgst));
    expect(sum('sgst')).toBe(paise(inv.sgst));
    expect(sum('igst')).toBe(paise(inv.igst));
  });

  test('a fully refunded order accepts no more refunds', async () => {
    const res = await request(asha, order.id, '1.00');
    expect(res.status).toBe(409);
  });

  test('history shows every step', async () => {
    const h = (await asha.get(`/api/orders/${order.id}`)).body.order.history.map((x) => x.toStatus);
    expect(h).toEqual(['CREATED', 'PAID', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUND_PENDING', 'REFUNDED']);
  });

  test('inter-state refund reverses IGST in proportion', async () => {
    const o = await paidOrder(rohan, rAddr, 'WORKSHOP-01', 2); // taxable 5000, IGST 900, total 5900
    const r = (await request(rohan, o.id, '1180.00')).body.refund; // 20%
    const res = await admin.post(`/api/refunds/${r.id}/approve`, {});
    const cn = (await rohan.get(`/api/credit-notes/${res.body.refund.creditNote.id}`)).body.creditNote;
    expect(cn).toMatchObject({ supplyType: 'INTER', taxableValue: '1000.00', cgst: '0.00', sgst: '0.00', igst: '180.00', total: '1180.00' });
  });

  test('odd amounts still reverse to the paisa: three instalments equal the invoice', async () => {
    const o = await paidOrder(asha, addr, 'NOTE-PK-12', 7); // 2100 + 12% = 2352.00
    let refunded = 0;
    for (const amount of ['777.77', '1000.01', '574.22']) {
      const r = (await request(asha, o.id, amount)).body.refund;
      expect((await admin.post(`/api/refunds/${r.id}/approve`, {})).status).toBe(200);
      refunded += paise(amount);
    }
    expect(refunded).toBe(235200);
    const inv = await db('invoices').where({ order_id: o.id }).first();
    const notes = await db('credit_notes').where({ invoice_id: inv.id });
    const parts = ['taxable_value', 'cgst', 'sgst', 'igst'];
    for (const k of parts) {
      expect(notes.reduce((s, n) => s + paise(n[k]), 0)).toBe(paise(inv[k === 'taxable_value' ? 'taxable_total' : k]));
    }
    expect(await status(asha, o.id)).toBe('REFUNDED');
  });

  test('credit note numbers are consecutive', async () => {
    const nums = (await db('credit_notes').orderBy('id')).map((c) => Number(c.credit_note_no.split('/')[2]));
    expect(nums).toEqual(nums.map((_, i) => nums[0] + i));
  });

  test('the original invoice is never changed by a refund', async () => {
    const inv = await db('invoices').where({ order_id: order.id }).first();
    expect(inv).toMatchObject({ taxable_total: '2500.00', cgst: '225.00', sgst: '225.00', total: '2950.00' });
  });
});

describe('rejecting refunds', () => {
  test('rejection puts a PAID order back to PAID and allows a new request', async () => {
    const o = await paidOrder(asha, addr, 'BAG-SCH-01', 1);
    const r = (await request(asha, o.id, '100.00')).body.refund;
    const res = await admin.post(`/api/refunds/${r.id}/reject`, { reason: 'Item was used' });
    expect(res.body.refund).toMatchObject({ status: 'FAILED', orderStatus: 'PAID' });
    expect(await db('credit_notes').where({ refund_id: r.id })).toHaveLength(0);
    expect((await request(asha, o.id, '100.00')).status).toBe(201);
  });

  test('rejection puts a FULFILLED order back to FULFILLED', async () => {
    const o = await paidOrder(asha, addr, 'BAG-SCH-01', 1);
    await admin.post(`/api/orders/${o.id}/fulfil`, {});
    const r = (await request(asha, o.id, '100.00')).body.refund;
    const res = await admin.post(`/api/refunds/${r.id}/reject`, {});
    expect(res.body.refund.orderStatus).toBe('FULFILLED');
  });

  test('rejection after a partial refund goes back to PARTIALLY_REFUNDED', async () => {
    const o = await paidOrder(asha, addr, 'BAG-SCH-01', 2);
    const a = (await request(asha, o.id, '300.00')).body.refund;
    await admin.post(`/api/refunds/${a.id}/approve`, {});
    const b = (await request(asha, o.id, '100.00')).body.refund;
    const res = await admin.post(`/api/refunds/${b.id}/reject`, {});
    expect(res.body.refund.orderStatus).toBe('PARTIALLY_REFUNDED');
  });

  test('a decided refund cannot be decided again', async () => {
    const o = await paidOrder(asha, addr, 'BAG-SCH-01', 1);
    const r = (await request(asha, o.id, '100.00')).body.refund;
    await admin.post(`/api/refunds/${r.id}/reject`, {});
    const again = await admin.post(`/api/refunds/${r.id}/approve`, {});
    expect(again.status).toBe(409);
    expect(again.body.error.code).toBe('REFUND_NOT_PENDING');
  });
});

describe('who can do what', () => {
  let order; let refund;
  beforeAll(async () => {
    order = await paidOrder(asha, addr, 'BAG-SCH-01', 1);
    refund = (await request(asha, order.id, '100.00')).body.refund;
  });

  test('customers cannot approve or reject', async () => {
    expect((await asha.post(`/api/refunds/${refund.id}/approve`, {})).status).toBe(403);
    expect((await asha.post(`/api/refunds/${refund.id}/reject`, {})).status).toBe(403);
    expect((await db('refunds').where({ id: refund.id }).first()).status).toBe('PENDING');
  });

  test('refunds are visible to the owner and admin only', async () => {
    expect((await asha.get(`/api/refunds/${refund.id}`)).status).toBe(200);
    expect((await admin.get(`/api/refunds/${refund.id}`)).status).toBe(200);
    expect((await rohan.get(`/api/refunds/${refund.id}`)).status).toBe(404);
    expect((await rohan.get(`/api/orders/${order.id}/refunds`)).status).toBe(404);
  });

  test('list shows own refunds; admin can filter by status', async () => {
    const mine = await asha.get('/api/refunds');
    expect(mine.body.refunds.length).toBeGreaterThan(0);
    expect((await rohan.get('/api/refunds')).body.refunds.every((r) => r.id !== refund.id)).toBe(true);
    const pending = await admin.get('/api/refunds?status=PENDING');
    expect(pending.body.refunds.every((r) => r.status === 'PENDING')).toBe(true);
    expect((await admin.get('/api/refunds?status=NOPE')).status).toBe(400);
  });

  test('credit notes are private too', async () => {
    const approved = await admin.post(`/api/refunds/${refund.id}/approve`, {});
    const cnId = approved.body.refund.creditNote.id;
    expect((await asha.get(`/api/credit-notes/${cnId}`)).status).toBe(200);
    expect((await rohan.get(`/api/credit-notes/${cnId}`)).status).toBe(404);
  });
});

describe('double submission on refunds', () => {
  test('the same request with the same key creates one refund', async () => {
    const o = await paidOrder(asha, addr, 'BAG-SCH-01', 1);
    const a = await request(asha, o.id, '100.00', 'Duplicate click', { key: 'refund-key-0001' });
    const b = await request(asha, o.id, '100.00', 'Duplicate click', { key: 'refund-key-0001' });
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(b.headers['idempotent-replay']).toBe('true');
    expect(b.body).toEqual(a.body);
    expect(await db('refunds').where({ order_id: o.id })).toHaveLength(1);
  });

  test('ten parallel requests with different keys create one refund', async () => {
    const o = await paidOrder(asha, addr, 'BAG-SCH-01', 1);
    const results = await Promise.all(Array.from({ length: 10 }, () => request(asha, o.id, '50.00')));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await db('refunds').where({ order_id: o.id })).toHaveLength(1);
  });

  test('ten parallel approvals issue exactly one credit note', async () => {
    const o = await paidOrder(asha, addr, 'BAG-SCH-01', 1);
    const r = (await request(asha, o.id, '100.00')).body.refund;
    const results = await Promise.all(Array.from({ length: 10 }, () => admin.post(`/api/refunds/${r.id}/approve`, {})));
    expect(results.filter((x) => x.status === 200)).toHaveLength(1);
    expect(results.filter((x) => x.status === 409).every((x) => x.body.error.code === 'REFUND_NOT_PENDING')).toBe(true);
    expect(await db('credit_notes').where({ refund_id: r.id })).toHaveLength(1);
  });

  test('refund writes need CSRF and an idempotency key', async () => {
    const o = await paidOrder(asha, addr, 'BAG-SCH-01', 1);
    expect((await request(asha, o.id, '10.00', 'Because', { csrf: false })).status).toBe(403);
    expect((await request(asha, o.id, '10.00', 'Because', { key: null })).status).toBe(400);
    const r = (await request(asha, o.id, '10.00')).body.refund;
    expect((await admin.post(`/api/refunds/${r.id}/approve`, {}, { csrf: false })).status).toBe(403);
  });

  test('the database allows only one pending refund per order even if the API is bypassed', async () => {
    const o = await paidOrder(asha, addr, 'BAG-SCH-01', 1);
    const payment = await db('payments').where({ order_id: o.id }).first();
    const row = { order_id: o.id, payment_id: payment.id, amount: 10, reason: 'x', status: 'PENDING' };
    await db('refunds').insert({ ...row, idempotency_key: 'raw-1' });
    await expect(db('refunds').insert({ ...row, idempotency_key: 'raw-2' }))
      .rejects.toMatchObject({ constraint: 'refunds_one_pending_per_order' });
  });
});
