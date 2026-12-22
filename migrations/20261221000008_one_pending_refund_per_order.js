// An order can have only one refund waiting for approval at a time. The API checks this, and this
// index makes the database refuse a second one even if two requests slip through together.
exports.up = (knex) => knex.raw(
  `CREATE UNIQUE INDEX refunds_one_pending_per_order ON refunds (order_id) WHERE status = 'PENDING'`,
);

exports.down = (knex) => knex.raw('DROP INDEX IF EXISTS refunds_one_pending_per_order');
