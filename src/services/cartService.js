const { priceLines, fromPaise } = require('../utils/gst');

// Returns the customer's open cart, creating it on first use. Safe if two requests race:
// the partial unique index allows only one OPEN cart per customer.
async function getOrCreateOpenCart(trx, customerId) {
  await trx.raw(
    `INSERT INTO carts (customer_id, status) VALUES (?, 'OPEN')
     ON CONFLICT (customer_id) WHERE status = 'OPEN' DO NOTHING`,
    [customerId],
  );
  return trx('carts').where({ customer_id: customerId, status: 'OPEN' }).first();
}

// What the cart looks like to the client, with prices and GST worked out
async function cartView(db, customerId) {
  const cart = await db('carts').where({ customer_id: customerId, status: 'OPEN' }).first();
  if (!cart) return emptyCart();
  const rows = await db('cart_items as ci')
    .join('products as p', 'p.id', 'ci.product_id')
    .where('ci.cart_id', cart.id)
    .orderBy('ci.id')
    .select('ci.product_id', 'ci.quantity', 'p.sku', 'p.name', 'p.hsn_sac', 'p.unit_price', 'p.gst_rate', 'p.is_active');
  const priced = priceLines(rows);
  return {
    id: cart.id,
    items: priced.lines.map((l) => ({
      productId: l.product_id, sku: l.sku, name: l.name, hsnSac: l.hsn_sac,
      unitPrice: l.unit_price, gstRate: l.gst_rate, quantity: l.quantity,
      available: l.is_active,
      taxableValue: fromPaise(l.taxable), tax: fromPaise(l.tax), lineTotal: fromPaise(l.taxable + l.tax),
    })),
    subtotal: fromPaise(priced.subtotal),
    taxTotal: fromPaise(priced.taxTotal),
    grandTotal: fromPaise(priced.grandTotal),
  };
}

const emptyCart = () => ({ id: null, items: [], subtotal: '0.00', taxTotal: '0.00', grandTotal: '0.00' });

module.exports = { getOrCreateOpenCart, cartView };
