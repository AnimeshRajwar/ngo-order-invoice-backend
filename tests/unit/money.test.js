const { toPaise, fromPaise, rateToHundredths } = require('../../src/utils/money');

describe('money', () => {
  test('toPaise parses rupees exactly', () => {
    expect(toPaise('450.00')).toBe(45000);
    expect(toPaise('0.07')).toBe(7);
    expect(toPaise('0.5')).toBe(50);
    expect(toPaise(12)).toBe(1200);
    expect(toPaise('19.99')).toBe(1999);
  });

  test('toPaise has no floating point drift', () => {
    expect(toPaise('0.1') + toPaise('0.2')).toBe(30);
    expect(toPaise('1.15')).toBe(115); // 1.15 * 100 would be 114.99999999999999
  });

  test('toPaise rejects bad input', () => {
    for (const bad of ['abc', '1.234', '-5', '', '1e3', null, undefined]) {
      expect(() => toPaise(bad)).toThrow();
    }
  });

  test('fromPaise formats with two decimals', () => {
    expect(fromPaise(45000)).toBe('450.00');
    expect(fromPaise(7)).toBe('0.07');
    expect(fromPaise(0)).toBe('0.00');
    expect(fromPaise(123456)).toBe('1234.56');
  });

  test('fromPaise rejects non-integers', () => {
    expect(() => fromPaise(1.5)).toThrow();
  });

  test('rateToHundredths', () => {
    expect(rateToHundredths('18.00')).toBe(1800);
    expect(rateToHundredths(5)).toBe(500);
    expect(rateToHundredths('2.5')).toBe(250);
  });
});
