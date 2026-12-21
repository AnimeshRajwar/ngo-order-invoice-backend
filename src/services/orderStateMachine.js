// Order lifecycle. The only legal moves are in TRANSITIONS; the database enforces the same table
// with a trigger (migration 000007), so even a direct SQL update cannot skip a step.
//
//   CREATED ──pay──> PAID ──fulfil──> FULFILLED
//      │               │                  │
//      └─cancel─> CANCELLED               │
//                      └───── refund requested ────> REFUND_PENDING
//                                        │               │
//          approved: PARTIALLY_REFUNDED or REFUNDED <────┤
//          rejected: back to the status it came from <───┘
const { conflict, notFound } = require('../errors');

const ORDER_STATUSES = [
  'CREATED', 'PAID', 'FULFILLED', 'CANCELLED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED',
];

const TRANSITIONS = {
  CREATED: ['PAID', 'CANCELLED'],
  PAID: ['FULFILLED', 'REFUND_PENDING'],
  FULFILLED: ['REFUND_PENDING'],
  PARTIALLY_REFUNDED: ['FULFILLED', 'REFUND_PENDING'],
  REFUND_PENDING: ['PAID', 'FULFILLED', 'PARTIALLY_REFUNDED', 'REFUNDED'],
  REFUNDED: [],
  CANCELLED: [],
};

const canTransition = (from, to) => (TRANSITIONS[from] || []).includes(to);

// Moves an order to a new status inside the caller's transaction.
// Locks the order row first, so two requests cannot both move it from the same status.
async function transition(trx, orderId, to, { actorId = null, reason = null } = {}) {
  const order = await trx('orders').where({ id: orderId }).forUpdate().first();
  if (!order) throw notFound('Order');
  if (!canTransition(order.status, to)) {
    throw conflict('INVALID_TRANSITION', `An order that is ${order.status} cannot become ${to}`, {
      from: order.status, to, allowed: TRANSITIONS[order.status] || [],
    });
  }
  const [updated] = await trx('orders').where({ id: orderId })
    .update({ status: to, updated_at: trx.fn.now() }).returning('*');
  await trx('order_status_history').insert({
    order_id: orderId, from_status: order.status, to_status: to, actor_id: actorId, reason,
  });
  return updated;
}

module.exports = { ORDER_STATUSES, TRANSITIONS, canTransition, transition };
