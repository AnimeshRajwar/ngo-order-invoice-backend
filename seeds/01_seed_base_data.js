// Demo data. GST rates below are SAMPLE values for testing, not tax advice:
// keep rates configurable and confirm real rates with the NGO's accountant.
const bcrypt = require('bcryptjs');

const TABLES = [
  'idempotency_keys', 'credit_notes', 'invoice_lines', 'invoices', 'invoice_sequences',
  'refunds', 'payments', 'order_status_history', 'order_items', 'orders',
  'cart_items', 'carts', 'products', 'addresses', 'customers',
];

exports.seed = async (knex) => {
  await knex.raw(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);

  const passwordHash = await bcrypt.hash('Password@123', 10);

  // --- customers ---------------------------------------------------------
  const customers = await knex('customers').insert([
    { name: 'NGO Admin', email: 'admin@ngo.example', phone: '9000000001',
      is_donor: false, password_hash: passwordHash, role: 'ADMIN' },
    { name: 'Asha Patel', email: 'asha@example.com', phone: '9000000002',
      is_donor: true, password_hash: passwordHash, role: 'CUSTOMER' },      // Gujarat: intra-state
    { name: 'Rohan Deshmukh', email: 'rohan@example.com', phone: '9000000003',
      is_donor: true, password_hash: passwordHash, role: 'CUSTOMER' },      // Maharashtra: inter-state
    { name: 'BrightFuture Traders', email: 'accounts@brightfuture.example', phone: '9000000004',
      gstin: '27ABCDE1234F1Z5', is_donor: false, password_hash: passwordHash, role: 'CUSTOMER' }, // B2B
  ]).returning(['id', 'email']);
  const id = Object.fromEntries(customers.map((c) => [c.email, c.id]));

  // --- addresses (state_code = GST state code; seller is 24 = Gujarat) ---
  await knex('addresses').insert([
    { customer_id: id['admin@ngo.example'], line1: '12 Gandhi Road', city: 'Ahmedabad',
      state_code: '24', pincode: '380001', is_billing: true },
    { customer_id: id['asha@example.com'], line1: '45 Ashram Road', city: 'Ahmedabad',
      state_code: '24', pincode: '380009', is_billing: true },
    { customer_id: id['rohan@example.com'], line1: '7 FC Road', city: 'Pune',
      state_code: '27', pincode: '411004', is_billing: true },
    { customer_id: id['accounts@brightfuture.example'], line1: '88 Linking Road', city: 'Mumbai',
      state_code: '27', pincode: '400050', is_billing: true },
  ]);

  // --- products: a spread of rates (0, 5, 12, 18) to exercise tax maths ---
  const products = await knex('products').insert([
    { sku: 'BOOK-SET-01', name: 'Primary School Textbook Set', hsn_sac: '4901', gst_rate: 0, unit_price: 450.00 },
    { sku: 'NOTE-PK-12', name: 'Notebook Pack (12)', hsn_sac: '4820', gst_rate: 12, unit_price: 300.00 },
    { sku: 'UNIF-SET-01', name: 'School Uniform Set', hsn_sac: '6211', gst_rate: 5, unit_price: 850.00 },
    { sku: 'BAG-SCH-01', name: 'School Bag', hsn_sac: '4202', gst_rate: 18, unit_price: 700.00 },
    { sku: 'LAMP-SOL-01', name: 'Solar Study Lamp', hsn_sac: '9405', gst_rate: 18, unit_price: 1200.00 },
    { sku: 'WORKSHOP-01', name: 'Teacher Training Workshop Seat', hsn_sac: '999293', gst_rate: 18, unit_price: 2500.00 },
  ]).returning(['id', 'sku']);
  const pid = Object.fromEntries(products.map((p) => [p.sku, p.id]));

  // --- one open cart each for the two donors -----------------------------
  const carts = await knex('carts').insert([
    { customer_id: id['asha@example.com'], status: 'OPEN' },
    { customer_id: id['rohan@example.com'], status: 'OPEN' },
  ]).returning(['id', 'customer_id']);
  const cartOf = Object.fromEntries(carts.map((c) => [c.customer_id, c.id]));

  await knex('cart_items').insert([
    { cart_id: cartOf[id['asha@example.com']], product_id: pid['BOOK-SET-01'], quantity: 10 },
    { cart_id: cartOf[id['asha@example.com']], product_id: pid['NOTE-PK-12'], quantity: 5 },
    { cart_id: cartOf[id['rohan@example.com']], product_id: pid['UNIF-SET-01'], quantity: 4 },
    { cart_id: cartOf[id['rohan@example.com']], product_id: pid['LAMP-SOL-01'], quantity: 2 },
  ]);

  // --- invoice / credit-note number series for FY 2026-27 ----------------
  await knex('invoice_sequences').insert([
    { financial_year: '2026-27', series_prefix: 'INV', last_number: 0 },
    { financial_year: '2026-27', series_prefix: 'CN', last_number: 0 },
  ]);
};
