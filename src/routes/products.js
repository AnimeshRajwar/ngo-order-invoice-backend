const express = require('express');
const { z } = require('zod');
const db = require('../config/db');
const validate = require('../middleware/validate');
const { requireRole } = require('../middleware/auth');
const { money, id } = require('../schemas');
const { product } = require('../serializers');
const { notFound, conflict } = require('../errors');

const router = express.Router();

const rate = money.refine((v) => Number(v) <= 100, 'GST rate must be between 0 and 100');

const createSchema = z.object({
  sku: z.string().trim().regex(/^[A-Za-z0-9_-]{2,50}$/, 'SKU: 2-50 letters, digits, _ or -'),
  name: z.string().trim().min(1).max(200),
  hsnSac: z.string().regex(/^[0-9]{4,8}$/, 'HSN/SAC must be 4 to 8 digits'),
  gstRate: rate,
  unitPrice: money.refine((v) => Number(v) > 0, 'Price must be above zero'),
  isActive: z.boolean().default(true),
}).strict();

// Written out (not derived from createSchema) so no default, such as isActive=true, sneaks into an update
const updateSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  hsnSac: z.string().regex(/^[0-9]{4,8}$/, 'HSN/SAC must be 4 to 8 digits').optional(),
  gstRate: rate.optional(),
  unitPrice: money.refine((v) => Number(v) > 0, 'Price must be above zero').optional(),
  isActive: z.boolean().optional(),
}).strict().refine((o) => Object.keys(o).length > 0, 'Nothing to update');

// GET /api/products   customers see active products; admins can add ?includeInactive=true
router.get('/', validate({
  query: z.object({ includeInactive: z.enum(['true', 'false']).default('false') }),
}), async (req, res) => {
  const q = db('products').orderBy('id');
  if (!(req.user.role === 'ADMIN' && req.valid.query.includeInactive === 'true')) q.where({ is_active: true });
  res.json({ products: (await q).map(product) });
});

router.get('/:id', validate({ params: z.object({ id }) }), async (req, res) => {
  const p = await db('products').where({ id: req.valid.params.id }).first();
  if (!p || (!p.is_active && req.user.role !== 'ADMIN')) throw notFound('Product');
  res.json({ product: product(p) });
});

// POST /api/products (admin)
router.post('/', requireRole('ADMIN'), validate({ body: createSchema }), async (req, res) => {
  const b = req.valid.body;
  try {
    const [p] = await db('products').insert({
      sku: b.sku, name: b.name, hsn_sac: b.hsnSac, gst_rate: b.gstRate, unit_price: b.unitPrice, is_active: b.isActive,
    }).returning('*');
    res.status(201).json({ product: product(p) });
  } catch (e) {
    if (e.code === '23505') throw conflict('SKU_TAKEN', 'A product with this SKU already exists');
    throw e;
  }
});

// PATCH /api/products/:id (admin). Old orders keep their price and rate: order items are snapshots.
router.patch('/:id', requireRole('ADMIN'), validate({ params: z.object({ id }), body: updateSchema }), async (req, res) => {
  const b = req.valid.body;
  const changes = {};
  if (b.name !== undefined) changes.name = b.name;
  if (b.hsnSac !== undefined) changes.hsn_sac = b.hsnSac;
  if (b.gstRate !== undefined) changes.gst_rate = b.gstRate;
  if (b.unitPrice !== undefined) changes.unit_price = b.unitPrice;
  if (b.isActive !== undefined) changes.is_active = b.isActive;
  const [p] = await db('products').where({ id: req.valid.params.id })
    .update({ ...changes, updated_at: db.fn.now() }).returning('*');
  if (!p) throw notFound('Product');
  res.json({ product: product(p) });
});

module.exports = router;
