// Database rows -> API shapes (camelCase, money as strings like "450.00")
const product = (p) => ({
  id: p.id, sku: p.sku, name: p.name, hsnSac: p.hsn_sac, gstRate: p.gst_rate,
  unitPrice: p.unit_price, isActive: p.is_active,
});

const address = (a) => ({
  id: a.id, line1: a.line1, city: a.city, stateCode: a.state_code, pincode: a.pincode, isBilling: a.is_billing,
});

module.exports = { product, address };
