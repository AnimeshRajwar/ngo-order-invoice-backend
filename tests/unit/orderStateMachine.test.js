const { ORDER_STATUSES, TRANSITIONS, canTransition } = require('../../src/services/orderStateMachine');

describe('order state machine table', () => {
  test('every status has an entry', () => {
    expect(Object.keys(TRANSITIONS).sort()).toEqual([...ORDER_STATUSES].sort());
  });

  test('the happy path is allowed', () => {
    expect(canTransition('CREATED', 'PAID')).toBe(true);
    expect(canTransition('PAID', 'FULFILLED')).toBe(true);
  });

  test('cancellation is only possible before payment', () => {
    expect(canTransition('CREATED', 'CANCELLED')).toBe(true);
    for (const s of ['PAID', 'FULFILLED', 'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED']) {
      expect(canTransition(s, 'CANCELLED')).toBe(false);
    }
  });

  test('cannot fulfil or refund an unpaid order', () => {
    expect(canTransition('CREATED', 'FULFILLED')).toBe(false);
    expect(canTransition('CREATED', 'REFUND_PENDING')).toBe(false);
    expect(canTransition('CREATED', 'REFUNDED')).toBe(false);
  });

  test('REFUNDED and CANCELLED are final', () => {
    expect(TRANSITIONS.REFUNDED).toEqual([]);
    expect(TRANSITIONS.CANCELLED).toEqual([]);
  });

  test('nothing moves back into CREATED, and no status moves to itself', () => {
    for (const from of ORDER_STATUSES) {
      expect(canTransition(from, 'CREATED')).toBe(false);
      expect(canTransition(from, from)).toBe(false);
    }
  });

  test('a refund always goes through REFUND_PENDING', () => {
    for (const from of ['PAID', 'FULFILLED', 'PARTIALLY_REFUNDED']) {
      expect(canTransition(from, 'REFUNDED')).toBe(false);
      expect(canTransition(from, 'PARTIALLY_REFUNDED') && from !== 'PARTIALLY_REFUNDED').toBe(false);
      expect(canTransition(from, 'REFUND_PENDING')).toBe(true);
    }
  });

  test('every status can be reached from CREATED', () => {
    const seen = new Set(['CREATED']);
    const queue = ['CREATED'];
    while (queue.length) {
      for (const next of TRANSITIONS[queue.shift()]) {
        if (!seen.has(next)) { seen.add(next); queue.push(next); }
      }
    }
    expect([...seen].sort()).toEqual([...ORDER_STATUSES].sort());
  });
});
