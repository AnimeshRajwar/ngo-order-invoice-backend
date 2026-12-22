// Refunds and credit notes.
//
//   customer/admin requests a refund  -> refund PENDING,    order REFUND_PENDING
//   admin approves                    -> refund COMPLETED,  credit note issued,
//                                        order PARTIALLY_REFUNDED (or REFUNDED when fully refunded)
//   admin rejects                     -> refund FAILED,     order returns to where it was
//
// GST rule: an issued invoice is never edited. A refund is documented by a credit note with its own
// number, which reverses the tax in proportion to the amount refunded.
const db = require('../config/db');
const { transition } = require('./orderStateMachine');
const { allocateNumber } = require('./invoiceService');
const { findAccessibleOrder } = require('./orderService');
const {
  toPaise, fromPaise, splitRefund, financialYear,
} = require('../utils/gst');
const { notFound, conflict, unprocessable } = require('../errors');

const sumPaise = (rows, col) => rows.reduce((s, r) => s + toPaise(r[col]), 0);

async function requestRefund(user, orderId, { amount, reason }, idempotencyKey) {
  await findAccessibleOrder(db, user, orderId); // 404 for other people's orders
  const refundId = await db.transaction(async (trx) => {
    // Locks the order and rejects orders that cannot be refunded (unpaid, cancelled, already waiting, fully refunded)
    await transition(trx, orderId, 'REFUND_PENDING', { actorId: user.id, reason: `Refund requested: ${reason}` });

    const payment = await trx('payments').where({ order_id: orderId, status: 'SUCCESS' }).first();
    if (!payment) throw unprocessable('NO_PAYMENT', 'This order has no successful payment to refund');
    const completed = await trx('refunds').where({ order_id: orderId, status: 'COMPLETED' });
    const available = toPaise(payment.amount) - sumPaise(completed, 'amount');
    const requested = toPaise(amount);
    if (requested > available) {
      throw unprocessable('REFUND_EXCEEDS_PAID', 'Refund is more than the amount still refundable', {
        requested: fromPaise(requested), refundable: fromPaise(available),
      });
    }

    const [refund] = await trx('refunds').insert({
      order_id: orderId, payment_id: payment.id, amount: fromPaise(requested), reason, status: 'PENDING',
      idempotency_key: `${user.id}:${idempotencyKey}`, // scoped to the customer so two people can use the same key
    }).returning('id');
    return refund.id;
  });
  return refundView(db, refundId);
}

// Admin approves: issue the credit note, mark the refund done, move the order on
async function approveRefund(admin, refundId, now = new Date()) {
  const found = await db('refunds').where({ id: refundId }).first();
  if (!found) throw notFound('Refund');

  await db.transaction(async (trx) => {
    await trx('orders').where({ id: found.order_id }).forUpdate().first(); // always lock the order first
    const refund = await trx('refunds').where({ id: refundId }).forUpdate().first();
    if (refund.status !== 'PENDING') {
      throw conflict('REFUND_NOT_PENDING', `This refund is already ${refund.status}`);
    }

    const invoice = await trx('invoices').where({ order_id: refund.order_id }).first();
    const earlier = await trx('credit_notes').where({ invoice_id: invoice.id });
    const remaining = {
      taxable: toPaise(invoice.taxable_total) - sumPaise(earlier, 'taxable_value'),
      cgst: toPaise(invoice.cgst) - sumPaise(earlier, 'cgst'),
      sgst: toPaise(invoice.sgst) - sumPaise(earlier, 'sgst'),
      igst: toPaise(invoice.igst) - sumPaise(earlier, 'igst'),
    };
    const parts = splitRefund(remaining, toPaise(refund.amount)); // proportional tax reversal

    const creditNoteNo = await allocateNumber(trx, 'CN', financialYear(now));
    await trx('credit_notes').insert({
      credit_note_no: creditNoteNo, invoice_id: invoice.id, refund_id: refund.id,
      taxable_value: fromPaise(parts.taxable), cgst: fromPaise(parts.cgst), sgst: fromPaise(parts.sgst),
      igst: fromPaise(parts.igst), created_at: now, updated_at: now,
    });
    await trx('refunds').where({ id: refund.id }).update({ status: 'COMPLETED', updated_at: trx.fn.now() });

    const payment = await trx('payments').where({ id: refund.payment_id }).first();
    const done = await trx('refunds').where({ order_id: refund.order_id, status: 'COMPLETED' });
    const fully = sumPaise(done, 'amount') === toPaise(payment.amount);
    await transition(trx, refund.order_id, fully ? 'REFUNDED' : 'PARTIALLY_REFUNDED', {
      actorId: admin.id, reason: `Refund ${creditNoteNo} approved`,
    });
  });
  return refundView(db, refundId);
}

// Admin rejects: the order goes back to the status it had before the request
async function rejectRefund(admin, refundId, reason) {
  const found = await db('refunds').where({ id: refundId }).first();
  if (!found) throw notFound('Refund');

  await db.transaction(async (trx) => {
    await trx('orders').where({ id: found.order_id }).forUpdate().first();
    const refund = await trx('refunds').where({ id: refundId }).forUpdate().first();
    if (refund.status !== 'PENDING') {
      throw conflict('REFUND_NOT_PENDING', `This refund is already ${refund.status}`);
    }
    await trx('refunds').where({ id: refund.id }).update({ status: 'FAILED', updated_at: trx.fn.now() });
    const request = await trx('order_status_history')
      .where({ order_id: refund.order_id, to_status: 'REFUND_PENDING' }).orderBy('id', 'desc').first();
    await transition(trx, refund.order_id, request.from_status, {
      actorId: admin.id, reason: `Refund rejected${reason ? `: ${reason}` : ''}`,
    });
  });
  return refundView(db, refundId);
}

async function refundView(conn, refundId) {
  const r = await conn('refunds').where({ id: refundId }).first();
  const cn = await conn('credit_notes').where({ refund_id: refundId }).first();
  const order = await conn('orders').where({ id: r.order_id }).first();
  return {
    id: r.id, orderId: r.order_id, orderStatus: order.status, paymentId: r.payment_id, amount: r.amount,
    reason: r.reason, status: r.status, createdAt: r.created_at,
    creditNote: cn ? { id: cn.id, creditNoteNo: cn.credit_note_no } : null,
  };
}

async function creditNoteView(conn, cn) {
  const invoice = await conn('invoices').where({ id: cn.invoice_id }).first();
  const order = await conn('orders').where({ id: invoice.order_id }).first();
  const refund = await conn('refunds').where({ id: cn.refund_id }).first();
  const total = toPaise(cn.taxable_value) + toPaise(cn.cgst) + toPaise(cn.sgst) + toPaise(cn.igst);
  return {
    id: cn.id, creditNoteNo: cn.credit_note_no, creditNoteDate: cn.created_at,
    invoiceId: invoice.id, invoiceNo: invoice.invoice_no, orderId: order.id, orderNo: order.order_no,
    refundId: refund.id, reason: refund.reason, supplyType: invoice.supply_type,
    sellerGstin: invoice.seller_gstin, buyerGstin: invoice.buyer_gstin, placeOfSupply: order.place_of_supply,
    taxableValue: cn.taxable_value, cgst: cn.cgst, sgst: cn.sgst, igst: cn.igst, total: fromPaise(total),
  };
}

module.exports = { requestRefund, approveRefund, rejectRefund, refundView, creditNoteView };
