const { toPaise, fromPaise, rateToHundredths } = require('./money');

// Tax on one line, rounded half-up to the nearest paisa.
// taxable (paise) * rate% = taxable * rateHundredths / 10000
function lineTax(taxablePaise, rate) {
  const rateH = rateToHundredths(rate);
  return Math.floor((taxablePaise * rateH * 2 + 10000) / 20000);
}

// Same state as the seller: tax is split into CGST + SGST (an odd paisa goes to SGST).
// Different state: all of it is IGST.
function splitTax(taxPaise, supplyType) {
  if (supplyType === 'INTRA') {
    const cgst = Math.floor(taxPaise / 2);
    return { cgst, sgst: taxPaise - cgst, igst: 0 };
  }
  return { cgst: 0, sgst: 0, igst: taxPaise };
}

function supplyTypeFor(placeOfSupplyStateCode, sellerStateCode) {
  return String(placeOfSupplyStateCode) === String(sellerStateCode) ? 'INTRA' : 'INTER';
}

// items: [{ quantity, unit_price, gst_rate }] -> priced lines with totals (paise)
function priceLines(items) {
  const lines = items.map((it) => {
    const taxable = it.quantity * toPaise(it.unit_price);
    const tax = lineTax(taxable, it.gst_rate);
    return { ...it, taxable, tax };
  });
  const subtotal = lines.reduce((s, l) => s + l.taxable, 0);
  const taxTotal = lines.reduce((s, l) => s + l.tax, 0);
  return { lines, subtotal, taxTotal, grandTotal: subtotal + taxTotal };
}

// Indian financial year (1 April - 31 March), judged in IST. 2026-12-21 -> '2026-27'
function financialYear(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: 'numeric',
  }).formatToParts(date);
  const year = Number(parts.find((p) => p.type === 'year').value);
  const month = Number(parts.find((p) => p.type === 'month').value);
  const start = month >= 4 ? year : year - 1;
  return `${start}-${String(start + 1).slice(2)}`;
}

// Splits a refund (gross paise) over the not-yet-credited parts of an invoice so the credit note
// reverses tax in proportion. Uses the largest-remainder method, so the parts always add up
// to the refund exactly and never exceed what is left on the invoice.
// remaining: { taxable, cgst, sgst, igst } (paise)
function splitRefund(remaining, refundPaise) {
  const keys = ['taxable', 'cgst', 'sgst', 'igst'];
  const rem = Object.fromEntries(keys.map((k) => [k, BigInt(remaining[k])]));
  const remGross = keys.reduce((s, k) => s + rem[k], 0n);
  const G = BigInt(refundPaise);
  if (G <= 0n) throw new RangeError('Refund must be positive');
  if (G > remGross) throw new RangeError('Refund exceeds what is left on the invoice');

  const parts = {};
  const remainders = [];
  let allocated = 0n;
  for (const k of keys) {
    const num = G * rem[k];
    parts[k] = num / remGross;
    remainders.push({ k, r: num % remGross });
    allocated += parts[k];
  }
  let leftover = G - allocated;
  remainders.sort((a, b) => (a.r === b.r ? 0 : a.r > b.r ? -1 : 1));
  for (const { k, r } of remainders) {
    if (leftover === 0n || r === 0n) break;
    parts[k] += 1n;
    leftover -= 1n;
  }
  return Object.fromEntries(keys.map((k) => [k, Number(parts[k])]));
}

module.exports = {
  lineTax, splitTax, supplyTypeFor, priceLines, financialYear, splitRefund, toPaise, fromPaise,
};
