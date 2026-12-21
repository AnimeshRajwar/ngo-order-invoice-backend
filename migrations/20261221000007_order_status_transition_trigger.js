// Database-level guard for the order state machine: an UPDATE that skips a step is refused,
// whoever runs it (the API, a script, or someone in psql).

const ALLOWED = [
  ['CREATED', 'PAID'], ['CREATED', 'CANCELLED'],
  ['PAID', 'FULFILLED'], ['PAID', 'REFUND_PENDING'],
  ['FULFILLED', 'REFUND_PENDING'],
  ['PARTIALLY_REFUNDED', 'FULFILLED'], ['PARTIALLY_REFUNDED', 'REFUND_PENDING'],
  ['REFUND_PENDING', 'PAID'], ['REFUND_PENDING', 'FULFILLED'],
  ['REFUND_PENDING', 'PARTIALLY_REFUNDED'], ['REFUND_PENDING', 'REFUNDED'],
];

exports.up = async (knex) => {
  const pairs = ALLOWED.map(([a, b]) => `('${a}','${b}')`).join(', ');
  await knex.raw(`
    CREATE FUNCTION enforce_order_transition() RETURNS trigger AS $$
    BEGIN
      IF NEW.status = OLD.status THEN
        RETURN NEW;
      END IF;
      IF (OLD.status, NEW.status) IN (${pairs}) THEN
        RETURN NEW;
      END IF;
      RAISE EXCEPTION 'Illegal order status change % -> %', OLD.status, NEW.status
        USING ERRCODE = '23514', CONSTRAINT = 'order_status_transition';
    END;
    $$ LANGUAGE plpgsql;
  `);
  await knex.raw(`
    CREATE TRIGGER orders_status_transition
    BEFORE UPDATE OF status ON orders
    FOR EACH ROW EXECUTE FUNCTION enforce_order_transition();
  `);
};

exports.down = async (knex) => {
  await knex.raw('DROP TRIGGER IF EXISTS orders_status_transition ON orders');
  await knex.raw('DROP FUNCTION IF EXISTS enforce_order_transition()');
};
