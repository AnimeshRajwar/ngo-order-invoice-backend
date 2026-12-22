const express = require('express');
const { z } = require('zod');
const db = require('../config/db');
const validate = require('../middleware/validate');
const { requireRole } = require('../middleware/auth');
const { id } = require('../schemas');
const { ORDER_STATUSES } = require('../services/orderStateMachine');
const orders = require('../services/orderService');
const S = require('../serializers');
const { invoiceView } = require('../services/invoiceService');
const { payOrder } = require('../services/paymentService');
const refundService = require('../services/refundService');
const { requestSchema } = require('./refunds');
const { notFound } = require('../errors');

const router = express.Router();
const idParam = z.object({ id });
const reasonBody = z.object({ reason: z.string().trim().max(500).optional() }).strict();

// POST /api/orders  checkout: turns the open cart into an order
router.post('/', validate({ body: z.object({ billingAddressId: id }).strict() }), async (req, res) => {
  const orderId = await orders.createFromCart(req.user, req.valid.body.billingAddressId);
  const order = await orders.findAccessibleOrder(db, req.user, orderId);
  res.status(201).json({ order: await orders.orderDetail(db, order) });
});

// GET /api/orders  own orders (admins: all, optionally ?customerId=)
router.get('/', validate({
  query: z.object({
    status: z.enum(ORDER_STATUSES).optional(),
    customerId: id.optional(),
    limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).default(0),
  }),
}), async (req, res) => {
  const { status, customerId, limit, offset } = req.valid.query;
  const q = db('orders');
  if (req.user.role === 'ADMIN') { if (customerId) q.where({ customer_id: customerId }); } else q.where({ customer_id: req.user.id });
  if (status) q.where({ status });
  const [{ count }] = await q.clone().count({ count: '*' });
  const rows = await q.orderBy('id', 'desc').limit(limit).offset(offset);
  res.json({ orders: rows.map(S.order), total: Number(count), limit, offset });
});

router.get('/:id', validate({ params: idParam }), async (req, res) => {
  const order = await orders.findAccessibleOrder(db, req.user, req.valid.params.id);
  res.json({ order: await orders.orderDetail(db, order) });
});

// GET /api/orders/:id/invoice
router.get('/:id/invoice', validate({ params: idParam }), async (req, res) => {
  const order = await orders.findAccessibleOrder(db, req.user, req.valid.params.id);
  const invoice = await db('invoices').where({ order_id: order.id }).first();
  if (!invoice) throw notFound('Invoice');
  res.json({ invoice: await invoiceView(db, invoice) });
});

const paySchema = z.object({
  method: z.enum(['UPI', 'CARD', 'NETBANKING', 'CASH']),
  providerRef: z.string().regex(/^[A-Za-z0-9_-]{6,100}$/, 'Reference: 6-100 letters, digits, _ or -').optional(),
}).strict();

// POST /api/orders/:id/pay  records the payment, marks the order PAID and issues the invoice
router.post('/:id/pay', validate({ params: idParam, body: paySchema }), async (req, res) => {
  res.json({ order: await payOrder(req.user, req.valid.params.id, req.valid.body) });
});

// POST /api/orders/:id/refunds  ask for a full or partial refund (waits for admin approval)
router.post('/:id/refunds', validate({ params: idParam, body: requestSchema }), async (req, res) => {
  const refund = await refundService.requestRefund(req.user, req.valid.params.id, req.valid.body, req.get('Idempotency-Key'));
  res.status(201).json({ refund });
});

// GET /api/orders/:id/refunds
router.get('/:id/refunds', validate({ params: idParam }), async (req, res) => {
  const order = await orders.findAccessibleOrder(db, req.user, req.valid.params.id);
  const rows = await db('refunds').where({ order_id: order.id }).orderBy('id');
  res.json({ refunds: await Promise.all(rows.map((r) => refundService.refundView(db, r.id))) });
});

// POST /api/orders/:id/cancel  only before payment (after payment, use a refund)
router.post('/:id/cancel', validate({ params: idParam, body: reasonBody }), async (req, res) => {
  res.json({ order: await orders.changeStatus(req.user, req.valid.params.id, 'CANCELLED', req.valid.body.reason || 'Cancelled') });
});

// POST /api/orders/:id/fulfil  admin marks a paid order as delivered
router.post('/:id/fulfil', requireRole('ADMIN'), validate({ params: idParam, body: reasonBody }), async (req, res) => {
  res.json({ order: await orders.changeStatus(req.user, req.valid.params.id, 'FULFILLED', req.valid.body.reason || 'Fulfilled') });
});

module.exports = router;
