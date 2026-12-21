// Database rows -> API shapes (camelCase, money as strings like "450.00")
const product = (p) => ({
  id: p.id, sku: p.sku, name: p.name, hsnSac: p.hsn_sac, gstRate: p.gst_rate,
  unitPrice: p.unit_price, isActive: p.is_active,
});

const address = (a) => ({
  id: a.id, line1: a.line1, city: a.city, stateCode: a.state_code, pincode: a.pincode, isBilling: a.is_billing,
});

module.exports = { product, address };

const order = (o) => ({
  id: o.id, orderNo: o.order_no, status: o.status, customerId: o.customer_id,
  billingAddressId: o.billing_address_id, placeOfSupply: o.place_of_supply,
  subtotal: o.subtotal, taxTotal: o.tax_total, grandTotal: o.grand_total,
  createdAt: o.created_at, updatedAt: o.updated_at,
});

const orderItem = (i) => ({
  id: i.id, productId: i.product_id, sku: i.sku, name: i.name, quantity: i.quantity,
  unitPrice: i.unit_price, hsnSac: i.hsn_sac, gstRate: i.gst_rate, taxableValue: i.taxable_value,
});

const historyRow = (h) => ({
  fromStatus: h.from_status, toStatus: h.to_status, actorId: h.actor_id, reason: h.reason, at: h.created_at,
});

module.exports.order = order;
module.exports.orderItem = orderItem;
module.exports.historyRow = historyRow;
