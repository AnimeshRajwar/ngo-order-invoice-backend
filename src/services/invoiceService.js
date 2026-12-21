// GST invoice numbers and tax breakdown.
//
// Numbers look like INV/26-27/000123: prefix / financial year / running number. That is at most
// 16 characters, unique, and restarts at 1 each financial year (1 April - 31 March). The running
// number comes from invoice_sequences. The UPDATE that bumps it locks the row until the surrounding
// transaction ends, so concurrent invoices queue up, and if an invoice fails to save its number
// rolls back too. That is what keeps the series consecutive with no gaps.
const env = require('../config/env');
const {
  lineTax, splitTax, supplyTypeFor, financialYear, toPaise, fromPaise,
} = require('../utils/gst');
const { AppError, conflict, notFound } = require('../errors');

const MAX_NUMBER = 999999;

function formatNumber(prefix, fy, n) {
  if (n > MAX_NUMBER) {
    throw new AppError(409, 'SERIES_EXHAUSTED', `The ${prefix} series for ${fy} is full`);
  }
  return `${prefix}/${fy.slice(2)}/${String(n).padStart(6, '0')}`;
}

// Next number in a series. Must be called inside the transaction that saves the document.
async function allocateNumber(trx, prefix, fy) {
  await trx.raw(
    `INSERT INTO invoice_sequences (financial_year, series_prefix, last_number) VALUES (?, ?, 0)
     ON CONFLICT (financial_year, series_prefix) DO NOTHING`,
    [fy, prefix],
  );
  const { rows } = await trx.raw(
    `UPDATE invoice_sequences SET last_number = last_number + 1, updated_at = now()
     WHERE financial_year = ? AND series_prefix = ? RETURNING last_number`,
    [fy, prefix],
  );
  return formatNumber(prefix, fy, rows[0].last_number);
}

// Creates the invoice for a paid order. Call inside the payment transaction.
async function generateForOrder(trx, orderId, now = new Date()) {
  const order = await trx('orders').where({ id: orderId }).first();
  if (!order) throw notFound('Order');
  if (await trx('invoices').where({ order_id: orderId }).first()) {
    throw conflict('INVOICE_EXISTS', 'This order already has an invoice');
  }
  const customer = await trx('customers').where({ id: order.customer_id }).first();
  const items = await trx('order_items as oi').join('products as p', 'p.id', 'oi.product_id')
    .where('oi.order_id', orderId).orderBy('oi.id').select('oi.*', 'p.name');

  const supplyType = supplyTypeFor(order.place_of_supply, env.sellerStateCode);
  const lines = items.map((it) => {
    const taxable = toPaise(it.taxable_value);
    const tax = lineTax(taxable, it.gst_rate);
    return { item: it, taxable, tax, ...splitTax(tax, supplyType) };
  });
  const sum = (k) => lines.reduce((s, l) => s + l[k], 0);
  const totals = { taxable: sum('taxable'), cgst: sum('cgst'), sgst: sum('sgst'), igst: sum('igst') };
  const total = totals.taxable + totals.cgst + totals.sgst + totals.igst;
  if (total !== toPaise(order.grand_total)) {
    // The order and invoice disagree: never issue a tax document that does not match the order
    throw new Error(`Invoice total ${total} does not match order total ${order.grand_total}`);
  }

  const fy = financialYear(now);
  const invoiceNo = await allocateNumber(trx, 'INV', fy);
  const [invoice] = await trx('invoices').insert({
    invoice_no: invoiceNo, order_id: orderId, financial_year: fy,
    seller_gstin: env.sellerGstin, buyer_gstin: customer.gstin || null, supply_type: supplyType,
    taxable_total: fromPaise(totals.taxable), cgst: fromPaise(totals.cgst), sgst: fromPaise(totals.sgst),
    igst: fromPaise(totals.igst), total: fromPaise(total), created_at: now, updated_at: now,
  }).returning('*');
  await trx('invoice_lines').insert(lines.map((l) => ({
    invoice_id: invoice.id, order_item_id: l.item.id, description: l.item.name, hsn_sac: l.item.hsn_sac,
    quantity: l.item.quantity, taxable_value: fromPaise(l.taxable), gst_rate: l.item.gst_rate,
    cgst: fromPaise(l.cgst), sgst: fromPaise(l.sgst), igst: fromPaise(l.igst),
  })));
  return invoice;
}

// Invoice as shown to the client
async function invoiceView(conn, invoice) {
  const [lines, order, creditNotes] = await Promise.all([
    conn('invoice_lines').where({ invoice_id: invoice.id }).orderBy('id'),
    conn('orders').where({ id: invoice.order_id }).first(),
    conn('credit_notes').where({ invoice_id: invoice.id }).orderBy('id'),
  ]);
  return {
    id: invoice.id,
    invoiceNo: invoice.invoice_no,
    invoiceDate: invoice.created_at,
    financialYear: invoice.financial_year,
    orderId: invoice.order_id,
    orderNo: order.order_no,
    sellerGstin: invoice.seller_gstin,
    buyerGstin: invoice.buyer_gstin,
    placeOfSupply: order.place_of_supply,
    supplyType: invoice.supply_type,
    lines: lines.map((l) => ({
      description: l.description, hsnSac: l.hsn_sac, quantity: l.quantity, gstRate: l.gst_rate,
      taxableValue: l.taxable_value, cgst: l.cgst, sgst: l.sgst, igst: l.igst,
      lineTotal: fromPaise(toPaise(l.taxable_value) + toPaise(l.cgst) + toPaise(l.sgst) + toPaise(l.igst)),
    })),
    taxableTotal: invoice.taxable_total,
    cgst: invoice.cgst,
    sgst: invoice.sgst,
    igst: invoice.igst,
    total: invoice.total,
    creditNotes: creditNotes.map((c) => ({ id: c.id, creditNoteNo: c.credit_note_no, createdAt: c.created_at })),
  };
}

module.exports = { allocateNumber, formatNumber, generateForOrder, invoiceView, MAX_NUMBER };
