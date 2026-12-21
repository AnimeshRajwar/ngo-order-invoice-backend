const crypto = require('crypto');
const db = require('../config/db');
const { priceLines, fromPaise } = require('../utils/gst');
const { notFound, unprocessable } = require('../errors');
const { transition } = require('./orderStateMachine');
const S = require('../serializers');

// Cart -> order, in one transaction: either everything below happens or nothing does.
async function createFromCart(customer, billingAddressId) {
  return db.transaction(async (trx) => {
    // Lock the open cart. A second checkout for the same cart waits here, then finds it CHECKED_OUT.
    const cart = await trx('carts').where({ customer_id: customer.id, status: 'OPEN' }).forUpdate().first();
    const items = cart
      ? await trx('cart_items as ci').join('products as p', 'p.id', 'ci.product_id')
        .where('ci.cart_id', cart.id).orderBy('ci.id')
        .select('ci.product_id', 'ci.quantity', 'p.sku', 'p.name', 'p.hsn_sac', 'p.unit_price', 'p.gst_rate', 'p.is_active')
      : [];
    if (!items.length) throw unprocessable('CART_EMPTY', 'Your cart is empty');

    const unavailable = items.filter((i) => !i.is_active).map((i) => i.sku);
    if (unavailable.length) {
      throw unprocessable('PRODUCT_UNAVAILABLE', 'Some products are no longer available. Remove them from your cart.', { skus: unavailable });
    }

    const address = await trx('addresses').where({ id: billingAddressId, customer_id: customer.id }).first();
    if (!address) throw notFound('Billing address');

    const priced = priceLines(items);
    // Place of supply decides CGST+SGST or IGST later; it is fixed now from the billing address
    const [created] = await trx('orders').insert({
      order_no: `TMP-${crypto.randomBytes(8).toString('hex')}`, // replaced below once the id is known
      customer_id: customer.id, billing_address_id: address.id, place_of_supply: address.state_code,
      status: 'CREATED', subtotal: fromPaise(priced.subtotal), tax_total: fromPaise(priced.taxTotal),
      grand_total: fromPaise(priced.grandTotal),
    }).returning('*');
    const orderNo = `ORD-${String(created.id).padStart(6, '0')}`;
    await trx('orders').where({ id: created.id }).update({ order_no: orderNo });

    // Snapshot price, HSN/SAC and GST rate: later catalogue changes never touch this order
    await trx('order_items').insert(priced.lines.map((l) => ({
      order_id: created.id, product_id: l.product_id, quantity: l.quantity,
      unit_price: l.unit_price, hsn_sac: l.hsn_sac, gst_rate: l.gst_rate, taxable_value: fromPaise(l.taxable),
    })));

    await trx('carts').where({ id: cart.id }).update({ status: 'CHECKED_OUT', updated_at: trx.fn.now() });
    await trx('order_status_history').insert({
      order_id: created.id, from_status: null, to_status: 'CREATED', actor_id: customer.id, reason: 'Order placed',
    });
    return created.id;
  });
}

// Finds an order the user is allowed to see. Customers get a 404 for other people's orders.
async function findAccessibleOrder(conn, user, orderId) {
  const q = conn('orders').where({ id: orderId });
  if (user.role !== 'ADMIN') q.where({ customer_id: user.id });
  const order = await q.first();
  if (!order) throw notFound('Order');
  return order;
}

async function orderDetail(conn, order) {
  const [items, history, payments, invoice, refunds] = await Promise.all([
    conn('order_items as oi').join('products as p', 'p.id', 'oi.product_id')
      .where('oi.order_id', order.id).orderBy('oi.id').select('oi.*', 'p.sku', 'p.name'),
    conn('order_status_history').where({ order_id: order.id }).orderBy('id'),
    conn('payments').where({ order_id: order.id }).orderBy('id'),
    conn('invoices').where({ order_id: order.id }).first(),
    conn('refunds').where({ order_id: order.id }).orderBy('id'),
  ]);
  return {
    ...S.order(order),
    items: items.map(S.orderItem),
    history: history.map(S.historyRow),
    payments: payments.map((p) => ({
      id: p.id, amount: p.amount, method: p.method, providerRef: p.provider_ref, status: p.status, createdAt: p.created_at,
    })),
    invoice: invoice ? { id: invoice.id, invoiceNo: invoice.invoice_no, total: invoice.total } : null,
    refunds: refunds.map((r) => ({
      id: r.id, amount: r.amount, reason: r.reason, status: r.status, createdAt: r.created_at,
    })),
  };
}

async function changeStatus(user, orderId, to, reason) {
  await findAccessibleOrder(db, user, orderId);
  await db.transaction((trx) => transition(trx, orderId, to, { actorId: user.id, reason }));
  return orderDetail(db, await findAccessibleOrder(db, user, orderId));
}

module.exports = { createFromCart, findAccessibleOrder, orderDetail, changeStatus };
