const express = require('express');
const { z } = require('zod');
const db = require('../config/db');
const validate = require('../middleware/validate');
const { id, stateCode } = require('../schemas');
const { address } = require('../serializers');
const { notFound, conflict } = require('../errors');

const router = express.Router();

const createSchema = z.object({
  line1: z.string().trim().min(3).max(255),
  city: z.string().trim().min(1).max(100),
  stateCode,
  pincode: z.string().regex(/^[0-9]{6}$/, 'Pincode must be 6 digits'),
  isBilling: z.boolean().default(true),
}).strict();

// Customers only ever see and change their own addresses
router.get('/', async (req, res) => {
  const rows = await db('addresses').where({ customer_id: req.user.id }).orderBy('id');
  res.json({ addresses: rows.map(address) });
});

router.post('/', validate({ body: createSchema }), async (req, res) => {
  const b = req.valid.body;
  const [a] = await db('addresses').insert({
    customer_id: req.user.id, line1: b.line1, city: b.city, state_code: b.stateCode,
    pincode: b.pincode, is_billing: b.isBilling,
  }).returning('*');
  res.status(201).json({ address: address(a) });
});

router.delete('/:id', validate({ params: z.object({ id }) }), async (req, res) => {
  try {
    const n = await db('addresses').where({ id: req.valid.params.id, customer_id: req.user.id }).del();
    if (!n) throw notFound('Address');
    res.json({ deleted: true });
  } catch (e) {
    if (e.code === '23503') throw conflict('ADDRESS_IN_USE', 'This address is used by an order and cannot be deleted');
    throw e;
  }
});

module.exports = router;
