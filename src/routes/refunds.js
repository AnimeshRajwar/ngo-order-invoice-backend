const express = require('express');
const { z } = require('zod');
const db = require('../config/db');
const validate = require('../middleware/validate');
const { requireRole } = require('../middleware/auth');
const { id, money } = require('../schemas');
const refunds = require('../services/refundService');
const { notFound } = require('../errors');

const refundRouter = express.Router(); // mounted at /api/refunds
const creditNoteRouter = express.Router(); // mounted at /api/credit-notes
const idParam = z.object({ id });

// Customers see refunds on their own orders; admins see all
const visibleRefunds = (user) => {
  const q = db('refunds as r').join('orders as o', 'o.id', 'r.order_id').select('r.*');
  if (user.role !== 'ADMIN') q.where('o.customer_id', user.id);
  return q;
};

refundRouter.get('/', validate({
  query: z.object({ status: z.enum(['PENDING', 'COMPLETED', 'FAILED']).optional() }),
}), async (req, res) => {
  const q = visibleRefunds(req.user).orderBy('r.id', 'desc').limit(100);
  if (req.valid.query.status) q.where('r.status', req.valid.query.status);
  const rows = await q;
  res.json({ refunds: await Promise.all(rows.map((r) => refunds.refundView(db, r.id))) });
});

refundRouter.get('/:id', validate({ params: idParam }), async (req, res) => {
  const r = await visibleRefunds(req.user).where('r.id', req.valid.params.id).first();
  if (!r) throw notFound('Refund');
  res.json({ refund: await refunds.refundView(db, r.id) });
});

refundRouter.post('/:id/approve', requireRole('ADMIN'), validate({ params: idParam, body: z.object({}).strict() }), async (req, res) => {
  res.json({ refund: await refunds.approveRefund(req.user, req.valid.params.id) });
});

refundRouter.post('/:id/reject', requireRole('ADMIN'), validate({
  params: idParam, body: z.object({ reason: z.string().trim().max(500).optional() }).strict(),
}), async (req, res) => {
  res.json({ refund: await refunds.rejectRefund(req.user, req.valid.params.id, req.valid.body.reason) });
});

creditNoteRouter.get('/:id', validate({ params: idParam }), async (req, res) => {
  const q = db('credit_notes as c').join('invoices as i', 'i.id', 'c.invoice_id')
    .join('orders as o', 'o.id', 'i.order_id').where('c.id', req.valid.params.id).select('c.*');
  if (req.user.role !== 'ADMIN') q.where('o.customer_id', req.user.id);
  const cn = await q.first();
  if (!cn) throw notFound('Credit note');
  res.json({ creditNote: await refunds.creditNoteView(db, cn) });
});

const requestSchema = z.object({
  amount: money.refine((v) => Number(v) > 0, 'Refund must be above zero'),
  reason: z.string().trim().min(3).max(500),
}).strict();

module.exports = { refundRouter, creditNoteRouter, requestSchema };
