const crypto = require('crypto');
const db = require('../config/db');
const { transition } = require('./orderStateMachine');
const { generateForOrder } = require('./invoiceService');
const { findAccessibleOrder, orderDetail } = require('./orderService');

// Records a successful payment, moves the order to PAID and issues the GST invoice.
// All three happen in ONE transaction: there is never a paid order without an invoice,
// an invoice without a payment, or a burnt invoice number.
//
// NOTE: this is a mock gateway. A real integration would create the payment as PENDING, then
// confirm it from the provider's webhook and run this same transaction there.
async function payOrder(user, orderId, { method, providerRef }) {
  await findAccessibleOrder(db, user, orderId); // 404 for other people's orders

  await db.transaction(async (trx) => {
    // Locks the order and rejects anything that is not CREATED (already paid, cancelled, ...)
    const order = await transition(trx, orderId, 'PAID', { actorId: user.id, reason: `Paid by ${method}` });
    await trx('payments').insert({
      order_id: orderId,
      amount: order.grand_total,
      method,
      provider_ref: providerRef || `MOCK-${crypto.randomBytes(8).toString('hex')}`,
      status: 'SUCCESS',
    });
    await generateForOrder(trx, orderId);
  });

  return orderDetail(db, await findAccessibleOrder(db, user, orderId));
}

module.exports = { payOrder };
