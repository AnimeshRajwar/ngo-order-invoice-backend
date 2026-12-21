const { z } = require('zod');
const { DECIMAL_RE } = require('./utils/money');

// Accepts 450, 450.5 or "450.50"; rejects more than 2 decimals, negatives, exponents
const money = z.union([z.string(), z.number()])
  .transform((v) => String(v).trim())
  .refine((v) => DECIMAL_RE.test(v), 'Must be a positive amount with at most 2 decimals');

const id = z.coerce.number().int().positive();

// GST state codes: 01-38, plus 97 (other territory) and 99 (centre jurisdiction)
const stateCode = z.string().regex(/^(0[1-9]|[12][0-9]|3[0-8]|97|99)$/, 'Use the 2-digit GST state code, e.g. 24');

module.exports = { money, id, stateCode };
