// All money maths is done in integer paise. Floating point never touches an amount.

const DECIMAL_RE = /^\d+(\.\d{1,2})?$/;

// '450.00' | 450 | '0.5'  ->  paise (integer)
function toPaise(value) {
  const s = String(value).trim();
  if (!DECIMAL_RE.test(s)) throw new TypeError(`Invalid money amount: ${value}`);
  const [rupees, frac = ''] = s.split('.');
  return Number(rupees) * 100 + Number(frac.padEnd(2, '0'));
}

// paise -> '450.00'
function fromPaise(paise) {
  const n = Number(paise);
  if (!Number.isInteger(n)) throw new TypeError(`Paise must be an integer: ${paise}`);
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}

// A GST rate like '18.00' or 5 -> hundredths of a percent (1800)
function rateToHundredths(rate) {
  const s = String(rate).trim();
  if (!DECIMAL_RE.test(s)) throw new TypeError(`Invalid rate: ${rate}`);
  const [whole, frac = ''] = s.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

module.exports = { toPaise, fromPaise, rateToHundredths, DECIMAL_RE };
