const { loggedIn, resetDb, makeOrder, db } = require('../helpers');
const { generateForOrder, allocateNumber, MAX_NUMBER } = require('../../src/services/invoiceService');

const gen = (orderId, now) => db.transaction((trx) => generateForOrder(trx, orderId, now));
const paise = (x) => Math.round(Number(x) * 100);

beforeAll(resetDb);
afterAll(() => db.destroy());

describe('tax breakdown', () => {
  test('same-state sale: CGST + SGST, no IGST', async () => {
    const o = await makeOrder(db, { stateCode: '24', lines: [{ sku: 'NOTE-PK-12', qty: 5 }, { sku: 'BOOK-SET-01', qty: 10 }] });
    const inv = await gen(o.id);
    expect(inv).toMatchObject({
      supply_type: 'INTRA', taxable_total: '6000.00', cgst: '90.00', sgst: '90.00', igst: '0.00', total: '6180.00',
    });
    expect(inv.invoice_no).toBe('INV/26-27/000001');
    const lines = await db('invoice_lines').where({ invoice_id: inv.id }).orderBy('id');
    expect(lines).toHaveLength(2);
    expect(lines.find((l) => l.hsn_sac === '4820')).toMatchObject({ taxable_value: '1500.00', gst_rate: '12.00', cgst: '90.00', sgst: '90.00', igst: '0.00' });
    expect(lines.find((l) => l.hsn_sac === '4901')).toMatchObject({ taxable_value: '4500.00', cgst: '0.00', sgst: '0.00', igst: '0.00' });
  });

  test('other-state sale: IGST only', async () => {
    const o = await makeOrder(db, { email: 'rohan@example.com', stateCode: '27', lines: [{ sku: 'UNIF-SET-01', qty: 4 }, { sku: 'LAMP-SOL-01', qty: 2 }] });
    const inv = await gen(o.id);
    expect(inv).toMatchObject({ supply_type: 'INTER', taxable_total: '5800.00', cgst: '0.00', sgst: '0.00', igst: '602.00', total: '6402.00' });
    expect(inv.invoice_no).toBe('INV/26-27/000002');
  });

  test('an odd paisa goes to SGST, and the halves still add up to the tax', async () => {
    // 0.99 at 5% = 0.0495 -> 5 paise -> CGST 2, SGST 3
    const o = await makeOrder(db, { stateCode: '24', lines: [{ sku: 'BOOK-SET-01', qty: 1, price: '0.99', rate: '5.00' }] });
    const inv = await gen(o.id);
    expect(inv).toMatchObject({ cgst: '0.02', sgst: '0.03', total: '1.04' });
  });

  test('tax is rounded per line, and invoice totals are the sum of the lines', async () => {
    const o = await makeOrder(db, { stateCode: '24', lines: [
      { sku: 'BAG-SCH-01', qty: 3, price: '33.33', rate: '18.00' },
      { sku: 'NOTE-PK-12', qty: 7, price: '17.77', rate: '12.00' },
      { sku: 'UNIF-SET-01', qty: 2, price: '49.99', rate: '5.00' },
    ] });
    const inv = await gen(o.id);
    const lines = await db('invoice_lines').where({ invoice_id: inv.id });
    const sum = (k) => lines.reduce((s, l) => s + paise(l[k]), 0);
    expect(paise(inv.cgst)).toBe(sum('cgst'));
    expect(paise(inv.sgst)).toBe(sum('sgst'));
    expect(paise(inv.taxable_total)).toBe(sum('taxable_value'));
    expect(paise(inv.total)).toBe(paise(o.grand_total)); // invoice always equals the order
    for (const l of lines) {
      expect(Math.abs(paise(l.cgst) - paise(l.sgst))).toBeLessThanOrEqual(1);
    }
  });

  test('the buyer GSTIN is recorded for business customers', async () => {
    const o = await makeOrder(db, { email: 'accounts@brightfuture.example', stateCode: '27', lines: [{ sku: 'BAG-SCH-01', qty: 1 }] });
    const inv = await gen(o.id);
    expect(inv.buyer_gstin).toBe('27ABCDE1234F1Z5');
    expect(inv.seller_gstin).toBe('24ABCDE1234F1Z5');
  });

  test('an order cannot be invoiced twice', async () => {
    const o = await makeOrder(db, { lines: [{ sku: 'BAG-SCH-01', qty: 1 }] });
    await gen(o.id);
    await expect(gen(o.id)).rejects.toMatchObject({ code: 'INVOICE_EXISTS' });
  });
});

describe('invoice numbering', () => {
  test('numbers are at most 16 characters', async () => {
    const o = await makeOrder(db, { lines: [{ sku: 'BAG-SCH-01', qty: 1 }] });
    const inv = await gen(o.id);
    expect(inv.invoice_no.length).toBeLessThanOrEqual(16);
    expect(inv.invoice_no).toMatch(/^INV\/\d{2}-\d{2}\/\d{6}$/);
  });

  test('20 invoices created at the same moment get 20 distinct consecutive numbers', async () => {
    const start = (await db('invoice_sequences').where({ series_prefix: 'INV', financial_year: '2026-27' }).first()).last_number;
    const orders = [];
    for (let i = 0; i < 20; i++) orders.push(await makeOrder(db, { lines: [{ sku: 'BAG-SCH-01', qty: 1 }] })); // eslint-disable-line no-await-in-loop
    const invoices = await Promise.all(orders.map((o) => gen(o.id)));
    const nums = invoices.map((i) => Number(i.invoice_no.split('/')[2])).sort((a, b) => a - b);
    expect(nums).toEqual(Array.from({ length: 20 }, (_, i) => start + 1 + i));
  });

  test('a failed invoice does not burn a number (no gaps)', async () => {
    const before = (await db('invoice_sequences').where({ series_prefix: 'INV', financial_year: '2026-27' }).first()).last_number;
    await expect(db.transaction(async (trx) => {
      await allocateNumber(trx, 'INV', '2026-27');
      throw new Error('payment failed after numbering');
    })).rejects.toThrow('payment failed');
    const o = await makeOrder(db, { lines: [{ sku: 'BAG-SCH-01', qty: 1 }] });
    const inv = await gen(o.id);
    expect(Number(inv.invoice_no.split('/')[2])).toBe(before + 1);
  });

  test('the series restarts at 1 on 1 April (IST)', async () => {
    const o = await makeOrder(db, { lines: [{ sku: 'BAG-SCH-01', qty: 1 }] });
    const inv = await gen(o.id, new Date('2027-03-31T18:30:00Z')); // 00:00 on 1 April 2027 IST
    expect(inv.invoice_no).toBe('INV/27-28/000001');
    expect(inv.financial_year).toBe('2027-28');
    const last = await makeOrder(db, { lines: [{ sku: 'BAG-SCH-01', qty: 1 }] });
    const old = await gen(last.id, new Date('2027-03-31T18:29:00Z')); // 23:59 on 31 March IST
    expect(old.financial_year).toBe('2026-27');
  });

  test('the credit-note series is separate from the invoice series', async () => {
    const trx = await db.transaction();
    const cn = await allocateNumber(trx, 'CN', '2026-27');
    await trx.rollback();
    expect(cn).toBe('CN/26-27/000001');
  });

  test('a full series refuses to issue number 1,000,000', async () => {
    await db('invoice_sequences').where({ series_prefix: 'INV', financial_year: '2026-27' }).update({ last_number: MAX_NUMBER });
    const o = await makeOrder(db, { lines: [{ sku: 'BAG-SCH-01', qty: 1 }] });
    await expect(gen(o.id)).rejects.toMatchObject({ code: 'SERIES_EXHAUSTED' });
    await db('invoice_sequences').where({ series_prefix: 'INV', financial_year: '2026-27' }).update({ last_number: 100 });
  });
});

describe('invoice endpoints', () => {
  let asha; let rohan; let admin; let order; let invoice;
  beforeAll(async () => {
    asha = await loggedIn('asha@example.com');
    rohan = await loggedIn('rohan@example.com');
    admin = await loggedIn('admin@ngo.example');
    order = await makeOrder(db, { lines: [{ sku: 'NOTE-PK-12', qty: 5 }] });
    invoice = await gen(order.id);
  });

  test('the owner reads the invoice by id and via the order', async () => {
    const a = await asha.get(`/api/invoices/${invoice.id}`);
    expect(a.status).toBe(200);
    expect(a.body.invoice).toMatchObject({
      invoiceNo: invoice.invoice_no, supplyType: 'INTRA', cgst: '90.00', sgst: '90.00', igst: '0.00', total: '1680.00', placeOfSupply: '24',
    });
    expect(a.body.invoice.lines[0]).toMatchObject({ hsnSac: '4820', lineTotal: '1680.00' });
    const b = await asha.get(`/api/orders/${order.id}/invoice`);
    expect(b.body.invoice.invoiceNo).toBe(invoice.invoice_no);
  });

  test('other customers cannot see it, admin can', async () => {
    expect((await rohan.get(`/api/invoices/${invoice.id}`)).status).toBe(404);
    expect((await rohan.get(`/api/orders/${order.id}/invoice`)).status).toBe(404);
    expect((await admin.get(`/api/invoices/${invoice.id}`)).status).toBe(200);
  });

  test('an order without an invoice is a 404', async () => {
    const unpaid = await makeOrder(db, { status: 'CREATED', lines: [{ sku: 'BAG-SCH-01', qty: 1 }] });
    expect((await asha.get(`/api/orders/${unpaid.id}/invoice`)).status).toBe(404);
  });

  test('list shows only my invoices', async () => {
    const mine = await asha.get('/api/invoices');
    const theirs = await rohan.get('/api/invoices');
    expect(mine.body.invoices.length).toBeGreaterThan(0);
    const mineIds = new Set(mine.body.invoices.map((i) => i.id));
    expect(theirs.body.invoices.some((i) => mineIds.has(i.id))).toBe(false);
  });

  test('invoices cannot be created through the API (read only)', async () => {
    expect((await asha.post('/api/invoices', {})).status).toBe(404);
  });
});
