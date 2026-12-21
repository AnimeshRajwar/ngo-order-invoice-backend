const express = require('express');
const { z } = require('zod');
const db = require('../config/db');
const validate = require('../middleware/validate');
const { id } = require('../schemas');
const { getOrCreateOpenCart, cartView } = require('../services/cartService');
const { notFound, unprocessable } = require('../errors');

const router = express.Router();
const MAX_QTY = 1000; // per product line

const qty = z.number().int().min(1).max(MAX_QTY);
const addSchema = z.object({ productId: id, quantity: qty }).strict();
const setSchema = z.object({ quantity: qty }).strict();
const productParam = z.object({ productId: id });

// GET /api/cart
router.get('/', async (req, res) => {
  res.json({ cart: await cartView(db, req.user.id) });
});

// POST /api/cart/items  adds to the quantity already in the cart
router.post('/items', validate({ body: addSchema }), async (req, res) => {
  const { productId, quantity } = req.valid.body;
  await db.transaction(async (trx) => {
    const product = await trx('products').where({ id: productId }).first();
    if (!product || !product.is_active) throw notFound('Product');
    const cart = await getOrCreateOpenCart(trx, req.user.id);
    const { rows } = await trx.raw(
      `INSERT INTO cart_items (cart_id, product_id, quantity) VALUES (?, ?, ?)
       ON CONFLICT (cart_id, product_id)
       DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity, updated_at = now()
       RETURNING quantity`,
      [cart.id, productId, quantity],
    );
    if (rows[0].quantity > MAX_QTY) {
      throw unprocessable('QUANTITY_LIMIT', `A cart line can hold at most ${MAX_QTY} units`);
    }
  });
  res.json({ cart: await cartView(db, req.user.id) });
});

// PATCH /api/cart/items/:productId  sets the quantity
router.patch('/items/:productId', validate({ params: productParam, body: setSchema }), async (req, res) => {
  const cart = await db('carts').where({ customer_id: req.user.id, status: 'OPEN' }).first();
  const n = cart
    ? await db('cart_items').where({ cart_id: cart.id, product_id: req.valid.params.productId })
      .update({ quantity: req.valid.body.quantity, updated_at: db.fn.now() })
    : 0;
  if (!n) throw notFound('Cart item');
  res.json({ cart: await cartView(db, req.user.id) });
});

// DELETE /api/cart/items/:productId
router.delete('/items/:productId', validate({ params: productParam }), async (req, res) => {
  const cart = await db('carts').where({ customer_id: req.user.id, status: 'OPEN' }).first();
  const n = cart
    ? await db('cart_items').where({ cart_id: cart.id, product_id: req.valid.params.productId }).del()
    : 0;
  if (!n) throw notFound('Cart item');
  res.json({ cart: await cartView(db, req.user.id) });
});

// DELETE /api/cart  empties the cart
router.delete('/', async (req, res) => {
  const cart = await db('carts').where({ customer_id: req.user.id, status: 'OPEN' }).first();
  if (cart) await db('cart_items').where({ cart_id: cart.id }).del();
  res.json({ cart: await cartView(db, req.user.id) });
});

module.exports = router;
