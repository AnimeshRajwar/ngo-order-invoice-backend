const db = require('../src/config/db');

const TABLES = [
  'customers', 'addresses', 'products', 'carts', 'cart_items', 'orders', 'order_items',
  'order_status_history', 'payments', 'refunds', 'invoice_sequences', 'invoices',
  'invoice_lines', 'credit_notes', 'idempotency_keys',
];

// Run fn inside a transaction that is always rolled back, and return its error (if any)
async function violation(fn) {
  try {
    await db.transaction(async (trx) => {
      await fn(trx);
      throw new Error('__rollback__');
    });
  } catch (e) {
    return e.message === '__rollback__' ? null : e;
  }
}

let asha, product, address;

beforeAll(async () => {
  await db.migrate.latest();
  await db.seed.run();
  asha = await db('customers').where({ email: 'asha@example.com' }).first();
  address = await db('addresses').where({ customer_id: asha.id }).first();
  product = await db('products').where({ sku: 'NOTE-PK-12' }).first();
});

afterAll(() => db.destroy());

const newOrder = (trx, no = 'ORD-T1') =>
  trx('orders').insert({
    order_no: no, customer_id: asha.id, billing_address_id: address.id,
    place_of_supply: '24', subtotal: 100, tax_total: 12, grand_total: 112,
  }).returning('*').then((r) => r[0]);

describe('migrations and seed data', () => {
  test('all 15 tables exist', async () => {
    for (const t of TABLES) expect(await db.schema.hasTable(t)).toBe(true);
  });

  test('seed data is loaded', async () => {
    expect(Number((await db('customers').count())[0].count)).toBe(4);
    expect(Number((await db('products').count())[0].count)).toBe(6);
    expect(Number((await db('invoice_sequences').count())[0].count)).toBe(2);
  });

  test('seeding twice does not duplicate data', async () => {
    await db.seed.run();
    expect(Number((await db('customers').count())[0].count)).toBe(4);
  });

  test('money columns are NUMERIC, not float', async () => {
    const { rows } = await db.raw(
      `SELECT data_type FROM information_schema.columns
       WHERE table_name='orders' AND column_name='grand_total'`);
    expect(rows[0].data_type).toBe('numeric');
  });
});

describe('database constraints', () => {
  test('rejects cart item with quantity 0', async () => {
    const cart = await db('carts').where({ customer_id: asha.id }).first();
    const err = await violation((trx) =>
      trx('cart_items').insert({ cart_id: cart.id, product_id: product.id + 1, quantity: 0 }));
    expect(err.message).toMatch(/cart_items_qty_chk/);
  });

  test('rejects the same product twice in one cart', async () => {
    const cart = await db('carts').where({ customer_id: asha.id }).first();
    const err = await violation((trx) =>
      trx('cart_items').insert({ cart_id: cart.id, product_id: product.id, quantity: 1 }));
    expect(err.message).toMatch(/cart_items_cart_id_product_id_unique/);
  });

  test('allows only one OPEN cart per customer', async () => {
    const err = await violation((trx) =>
      trx('carts').insert({ customer_id: asha.id, status: 'OPEN' }));
    expect(err.message).toMatch(/carts_one_open_per_customer/);
  });

  test('rejects an invalid GSTIN', async () => {
    const err = await violation((trx) =>
      trx('customers').update({ gstin: 'NOT-A-GSTIN' }).where({ id: asha.id }));
    expect(err.message).toMatch(/customers_gstin_chk/);
  });

  test('rejects an unknown order status', async () => {
    const err = await violation(async (trx) => {
      await trx('orders').insert({
        order_no: 'ORD-BADSTATUS', customer_id: asha.id, billing_address_id: address.id,
        place_of_supply: '24', status: 'SHIPPED', subtotal: 100, tax_total: 12, grand_total: 112,
      });
    });
    expect(err.message).toMatch(/orders_status_chk/);
  });

  test('rejects an order whose total does not add up', async () => {
    const err = await violation((trx) =>
      trx('orders').insert({
        order_no: 'ORD-BAD', customer_id: asha.id, billing_address_id: address.id,
        place_of_supply: '24', subtotal: 100, tax_total: 12, grand_total: 999,
      }));
    expect(err.message).toMatch(/orders_amounts_chk/);
  });

  test('rejects duplicate order numbers', async () => {
    const err = await violation(async (trx) => {
      await newOrder(trx, 'ORD-DUP');
      await newOrder(trx, 'ORD-DUP');
    });
    expect(err.message).toMatch(/orders_order_no_unique/);
  });

  test('rejects duplicate payment provider reference', async () => {
    const err = await violation(async (trx) => {
      const o = await newOrder(trx);
      const p = { order_id: o.id, amount: 112, method: 'UPI', provider_ref: 'PAY-1' };
      await trx('payments').insert(p);
      await trx('payments').insert(p);
    });
    expect(err.message).toMatch(/payments_provider_ref_unique/);
  });

  const invoice = (o, extra = {}) => ({
    invoice_no: 'INV/26-27/0001', order_id: o.id, financial_year: '2026-27',
    seller_gstin: '24ABCDE1234F1Z5', supply_type: 'INTRA',
    taxable_total: 100, cgst: 6, sgst: 6, igst: 0, total: 112, ...extra,
  });

  test('accepts a valid intra-state invoice (CGST + SGST)', async () => {
    const err = await violation(async (trx) => trx('invoices').insert(invoice(await newOrder(trx))));
    expect(err).toBeNull();
  });

  test('rejects IGST on an intra-state invoice', async () => {
    const err = await violation(async (trx) =>
      trx('invoices').insert(invoice(await newOrder(trx), { cgst: 0, sgst: 0, igst: 12 })));
    expect(err.message).toMatch(/invoices_tax_split_chk/);
  });

  test('rejects CGST/SGST on an inter-state invoice', async () => {
    const err = await violation(async (trx) =>
      trx('invoices').insert(invoice(await newOrder(trx), { supply_type: 'INTER' })));
    expect(err.message).toMatch(/invoices_tax_split_chk/);
  });

  test('rejects an invoice whose total is wrong', async () => {
    const err = await violation(async (trx) =>
      trx('invoices').insert(invoice(await newOrder(trx), { total: 500 })));
    expect(err.message).toMatch(/invoices_total_chk/);
  });

  test('rejects an invoice number longer than 16 characters', async () => {
    const err = await violation(async (trx) =>
      trx('invoices').insert(invoice(await newOrder(trx), { invoice_no: 'INV/2026-27/000000001' })));
    expect(err).not.toBeNull();
  });

  test('rejects a second invoice for the same order', async () => {
    const err = await violation(async (trx) => {
      const o = await newOrder(trx);
      await trx('invoices').insert(invoice(o));
      await trx('invoices').insert(invoice(o, { invoice_no: 'INV/26-27/0002' }));
    });
    expect(err.message).toMatch(/invoices_order_id_unique/);
  });

  test('rejects a duplicate idempotency key for the same customer', async () => {
    const row = { key: 'k1', customer_id: asha.id, endpoint: 'POST /orders', request_hash: 'a'.repeat(64) };
    const err = await violation(async (trx) => {
      await trx('idempotency_keys').insert(row);
      await trx('idempotency_keys').insert(row);
    });
    expect(err.message).toMatch(/idempotency_keys_key_customer_id_unique/);
  });

  test('rejects a refund of zero or less', async () => {
    const err = await violation(async (trx) => {
      const o = await newOrder(trx);
      const [p] = await trx('payments').insert(
        { order_id: o.id, amount: 112, method: 'UPI', provider_ref: 'PAY-2' }).returning('id');
      await trx('refunds').insert(
        { order_id: o.id, payment_id: p.id, amount: 0, reason: 'x', idempotency_key: 'r1' });
    });
    expect(err.message).toMatch(/refunds_amount_chk/);
  });
});
