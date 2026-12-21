const request = require('supertest');
const crypto = require('crypto');
const app = require('../src/app');
const db = require('../src/config/db');

// A browser-like client: keeps cookies, attaches the CSRF token and an Idempotency-Key to every write.
class Client {
  constructor() {
    this.agent = request.agent(app);
    this.csrfToken = null;
  }

  async refreshCsrf() {
    const res = await this.agent.get('/api/csrf-token');
    this.csrfToken = res.body.csrfToken;
    return this.csrfToken;
  }

  async login(email, password = 'Password@123') {
    await this.refreshCsrf();
    const res = await this.write('post', '/api/auth/login', { email, password });
    if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
    this.csrfToken = res.body.csrfToken;
    return res;
  }

  get(url) { return this.agent.get(url); }

  // opts: { key: custom idempotency key | null to omit, csrf: false to omit the token }
  write(method, url, body, opts = {}) {
    let r = this.agent[method](url);
    if (opts.csrf !== false && this.csrfToken) r = r.set('X-CSRF-Token', this.csrfToken);
    if (opts.key !== null && !url.startsWith('/api/auth/')) {
      r = r.set('Idempotency-Key', opts.key || crypto.randomUUID());
    }
    return r.send(body === undefined ? {} : body);
  }

  post(url, body, opts) { return this.write('post', url, body, opts); }
  put(url, body, opts) { return this.write('put', url, body, opts); }
  patch(url, body, opts) { return this.write('patch', url, body, opts); }
  delete(url, opts) { return this.write('delete', url, undefined, opts); }
}

async function loggedIn(email) {
  const c = new Client();
  await c.login(email);
  return c;
}

async function resetDb() {
  await db.migrate.latest();
  await db.seed.run();
}

let orderSeq = 0;

// Inserts an order (default status PAID) with snapshot items, bypassing the API.
// lines: [{ sku, qty }]. Returns the order row.
async function makeOrder(conn, { email = 'asha@example.com', stateCode, status = 'PAID', lines }) {
  const { priceLines, fromPaise } = require('../src/utils/gst');
  const customer = await conn('customers').where({ email }).first();
  const address = await conn('addresses').where({ customer_id: customer.id }).first();
  const items = [];
  for (const l of lines) {
    const p = await conn('products').where({ sku: l.sku }).first();
    items.push({ product_id: p.id, quantity: l.qty, unit_price: l.price || p.unit_price, hsn_sac: p.hsn_sac, gst_rate: l.rate ?? p.gst_rate });
  }
  const priced = priceLines(items);
  orderSeq += 1;
  const [order] = await conn('orders').insert({
    order_no: `ORD-T${Date.now() % 1e8}${orderSeq}`, customer_id: customer.id, billing_address_id: address.id,
    place_of_supply: stateCode || address.state_code, status, subtotal: fromPaise(priced.subtotal),
    tax_total: fromPaise(priced.taxTotal), grand_total: fromPaise(priced.grandTotal),
  }).returning('*');
  await conn('order_items').insert(priced.lines.map((l) => ({
    order_id: order.id, product_id: l.product_id, quantity: l.quantity, unit_price: l.unit_price,
    hsn_sac: l.hsn_sac, gst_rate: l.gst_rate, taxable_value: fromPaise(l.taxable),
  })));
  return order;
}

module.exports = { Client, loggedIn, resetDb, makeOrder, db, app };
