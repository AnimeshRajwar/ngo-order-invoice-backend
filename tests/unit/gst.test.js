const {
  lineTax, splitTax, supplyTypeFor, priceLines, financialYear, splitRefund,
} = require('../../src/utils/gst');

describe('line tax', () => {
  test('18% on Rs 1200', () => expect(lineTax(120000, '18.00')).toBe(21600));
  test('0% is zero', () => expect(lineTax(45000, '0.00')).toBe(0));
  test('rounds half up: 5% of 99.99 = 4.9995 -> 5.00', () => expect(lineTax(9999, '5.00')).toBe(500));
  test('rounds down below half: 5% of 99.98 = 4.999 -> 5.00', () => expect(lineTax(9998, '5.00')).toBe(500));
  test('12% of Rs 1.01 = 0.1212 -> 0.12', () => expect(lineTax(101, '12.00')).toBe(12));
});

describe('tax split', () => {
  test('intra-state splits into CGST and SGST', () => {
    expect(splitTax(14400, 'INTRA')).toEqual({ cgst: 7200, sgst: 7200, igst: 0 });
  });
  test('odd paisa goes to SGST so the halves add up', () => {
    expect(splitTax(501, 'INTRA')).toEqual({ cgst: 250, sgst: 251, igst: 0 });
  });
  test('inter-state is all IGST', () => {
    expect(splitTax(14400, 'INTER')).toEqual({ cgst: 0, sgst: 0, igst: 14400 });
  });
  test('supply type compares state codes', () => {
    expect(supplyTypeFor('24', '24')).toBe('INTRA');
    expect(supplyTypeFor('27', '24')).toBe('INTER');
  });
});

describe('priceLines', () => {
  test('prices a mixed basket', () => {
    const r = priceLines([
      { quantity: 10, unit_price: '450.00', gst_rate: '0.00' },
      { quantity: 5, unit_price: '300.00', gst_rate: '12.00' },
    ]);
    expect(r.subtotal).toBe(450000 + 150000);
    expect(r.taxTotal).toBe(0 + 18000);
    expect(r.grandTotal).toBe(618000);
  });
});

describe('financial year (IST)', () => {
  test('December 2026 is 2026-27', () => expect(financialYear(new Date('2026-12-21T10:00:00Z'))).toBe('2026-27'));
  test('January 2027 is still 2026-27', () => expect(financialYear(new Date('2027-01-05T10:00:00Z'))).toBe('2026-27'));
  test('last minute of 31 March IST is the old year', () =>
    expect(financialYear(new Date('2027-03-31T18:29:00Z'))).toBe('2026-27')); // 23:59 IST
  test('midnight 1 April IST starts the new year', () =>
    expect(financialYear(new Date('2027-03-31T18:30:00Z'))).toBe('2027-28')); // 00:00 IST
});

describe('refund split (credit note tax reversal)', () => {
  const inv = { taxable: 100000, cgst: 9000, sgst: 9000, igst: 0 }; // gross 118000

  test('full refund returns exactly what is left', () => {
    expect(splitRefund(inv, 118000)).toEqual(inv);
  });

  test('half refund reverses half of each part', () => {
    expect(splitRefund(inv, 59000)).toEqual({ taxable: 50000, cgst: 4500, sgst: 4500, igst: 0 });
  });

  test('parts always add up to the refund and stay within what is left (fuzz)', () => {
    let seed = 12345;
    const rnd = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
    for (let i = 0; i < 3000; i++) {
      const intra = rnd(2) === 0;
      const taxable = 1 + rnd(5_000_000);
      const tax = rnd(Math.max(1, Math.floor(taxable / 2)));
      const cgst = intra ? Math.floor(tax / 2) : 0;
      const sgst = intra ? tax - cgst : 0;
      const igst = intra ? 0 : tax;
      const rem = { taxable, cgst, sgst, igst };
      const gross = taxable + cgst + sgst + igst;
      const refund = 1 + rnd(gross);
      const p = splitRefund(rem, refund);
      expect(p.taxable + p.cgst + p.sgst + p.igst).toBe(refund);
      for (const k of Object.keys(rem)) {
        expect(p[k]).toBeGreaterThanOrEqual(0);
        expect(p[k]).toBeLessThanOrEqual(rem[k]);
      }
    }
  });

  test('refunding in instalments reverses exactly the invoice, nothing more or less', () => {
    let rem = { ...inv };
    const total = { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    for (const amount of [33333, 1, 50000, 34666]) { // sums to 118000
      const p = splitRefund(rem, amount);
      for (const k of Object.keys(rem)) { rem[k] -= p[k]; total[k] += p[k]; }
    }
    expect(total).toEqual(inv);
    expect(rem).toEqual({ taxable: 0, cgst: 0, sgst: 0, igst: 0 });
  });

  test('rejects a refund larger than what is left', () => {
    expect(() => splitRefund(inv, 118001)).toThrow(RangeError);
    expect(() => splitRefund(inv, 0)).toThrow(RangeError);
  });
});
