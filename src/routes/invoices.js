const express = require('express');
const { z } = require('zod');
const db = require('../config/db');
const validate = require('../middleware/validate');
const { id } = require('../schemas');
const { invoiceView } = require('../services/invoiceService');
const { notFound } = require('../errors');

const router = express.Router();

// Customers see invoices for their own orders; admins see all
const visibleInvoices = (user) => {
  const q = db('invoices as i').join('orders as o', 'o.id', 'i.order_id').select('i.*');
  if (user.role !== 'ADMIN') q.where('o.customer_id', user.id);
  return q;
};

router.get('/', async (req, res) => {
  const rows = await visibleInvoices(req.user).orderBy('i.id', 'desc').limit(100);
  res.json({ invoices: rows.map((i) => ({
    id: i.id, invoiceNo: i.invoice_no, orderId: i.order_id, total: i.total, invoiceDate: i.created_at,
  })) });
});

router.get('/:id', validate({ params: z.object({ id }) }), async (req, res) => {
  const invoice = await visibleInvoices(req.user).where('i.id', req.valid.params.id).first();
  if (!invoice) throw notFound('Invoice');
  res.json({ invoice: await invoiceView(db, invoice) });
});

module.exports = router;
