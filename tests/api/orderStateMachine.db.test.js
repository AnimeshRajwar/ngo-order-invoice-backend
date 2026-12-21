const { resetDb, db } = require('../helpers');
const { ORDER_STATUSES, canTransition, transition } = require('../../src/services/orderStateMachine');

let customer; let address;
beforeAll(async () => {
  await resetDb();
  customer = await db('customers').where({ email: 'asha@example.com' }).first();
  address = await db('addresses').where({ customer_id: customer.id }).first();
});
afterAll(() => db.destroy());

let n = 0;
const makeOrder = (conn, status = 'CREATED') => conn('orders').insert({
  order_no: `ORD-SM-${++n}`, customer_id: customer.id, billing_address_id: address.id, place_of_supply: '24',
  status, subtotal: 100, tax_total: 0, grand_total: 100,
}).returning('*').then((r) => r[0]);

// Runs fn in a transaction that is always rolled back, and returns what fn returned
async function rolledBack(fn) {
  const ROLLBACK = new Error('rollback');
  let result;
  try {
    await db.transaction(async (trx) => { result = await fn(trx); throw ROLLBACK; });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
  return result;
}

describe('transition()', () => {
  test('moves the order and writes a history row with actor and reason', async () => {
    const out = await rolledBack(async (trx) => {
      const o = await makeOrder(trx);
      const updated = await transition(trx, o.id, 'PAID', { actorId: customer.id, reason: 'Paid by UPI' });
      const history = await trx('order_status_history').where({ order_id: o.id });
      return { updated, history };
    });
    expect(out.updated.status).toBe('PAID');
    expect(out.history).toHaveLength(1);
    expect(out.history[0]).toMatchObject({ from_status: 'CREATED', to_status: 'PAID', actor_id: customer.id, reason: 'Paid by UPI' });
  });

  test('an illegal move is a 409 and changes nothing', async () => {
    const out = await rolledBack(async (trx) => {
      const o = await makeOrder(trx);
      let err;
      try { await transition(trx, o.id, 'FULFILLED'); } catch (e) { err = e; }
      const after = await trx('orders').where({ id: o.id }).first();
      const history = await trx('order_status_history').where({ order_id: o.id });
      return { err, after, history };
    });
    expect(out.err.status).toBe(409);
    expect(out.err.code).toBe('INVALID_TRANSITION');
    expect(out.err.details.allowed).toEqual(['PAID', 'CANCELLED']);
    expect(out.after.status).toBe('CREATED');
    expect(out.history).toHaveLength(0);
  });

  test('unknown order is a 404', async () => {
    const err = await db.transaction((trx) => transition(trx, 987654, 'PAID')).catch((e) => e);
    expect(err.status).toBe(404);
  });

  test('two simultaneous moves from the same status: exactly one wins', async () => {
    const o = await makeOrder(db);
    const results = await Promise.allSettled([
      db.transaction((trx) => transition(trx, o.id, 'PAID')),
      db.transaction((trx) => transition(trx, o.id, 'CANCELLED')),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const lost = results.find((r) => r.status === 'rejected');
    expect(lost.reason.code).toBe('INVALID_TRANSITION');
    expect(await db('order_status_history').where({ order_id: o.id })).toHaveLength(1);
    await db('orders').where({ id: o.id }).del();
  });
});

describe('database trigger matches the JavaScript table', () => {
  test('an illegal direct UPDATE is refused by PostgreSQL', async () => {
    const o = await makeOrder(db);
    await expect(db('orders').where({ id: o.id }).update({ status: 'REFUNDED' }))
      .rejects.toMatchObject({ code: '23514', constraint: 'order_status_transition' });
    expect((await db('orders').where({ id: o.id }).first()).status).toBe('CREATED');
    await db('orders').where({ id: o.id }).del();
  });

  test('every JavaScript-allowed move is accepted and every other one refused (all 49 pairs)', async () => {
    const bad = [];
    for (const from of ORDER_STATUSES) {
      for (const to of ORDER_STATUSES) {
        const o = await makeOrder(db, from); // eslint-disable-line no-await-in-loop
        let accepted = true;
        try { await db('orders').where({ id: o.id }).update({ status: to }); } catch { accepted = false; } // eslint-disable-line no-await-in-loop
        const expected = from === to || canTransition(from, to);
        if (accepted !== expected) bad.push(`${from}->${to}`);
        await db('orders').where({ id: o.id }).del(); // eslint-disable-line no-await-in-loop
      }
    }
    expect(bad).toEqual([]);
  });
});
