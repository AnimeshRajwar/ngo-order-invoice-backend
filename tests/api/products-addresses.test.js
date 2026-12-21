const { loggedIn, resetDb, db } = require('../helpers');

let admin; let asha;
beforeAll(async () => {
  await resetDb();
  admin = await loggedIn('admin@ngo.example');
  asha = await loggedIn('asha@example.com');
});
afterAll(() => db.destroy());

const newProduct = (o = {}) => ({
  sku: 'PEN-BOX-10', name: 'Pen Box (10)', hsnSac: '9608', gstRate: 18, unitPrice: '120.00', ...o,
});

describe('products', () => {
  test('customers can list active products', async () => {
    const res = await asha.get('/api/products');
    expect(res.status).toBe(200);
    expect(res.body.products).toHaveLength(6);
    expect(res.body.products[0]).toMatchObject({ sku: 'BOOK-SET-01', gstRate: '0.00', unitPrice: '450.00' });
  });

  test('login is required', async () => {
    const { Client } = require('../helpers');
    expect((await new Client().get('/api/products')).status).toBe(401);
  });

  test('customers cannot create products', async () => {
    const res = await asha.post('/api/products', newProduct());
    expect(res.status).toBe(403);
  });

  test('admin creates a product', async () => {
    const res = await admin.post('/api/products', newProduct());
    expect(res.status).toBe(201);
    expect(res.body.product).toMatchObject({ sku: 'PEN-BOX-10', gstRate: '18.00', unitPrice: '120.00', isActive: true });
  });

  test('duplicate SKU is a 409', async () => {
    const res = await admin.post('/api/products', newProduct());
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('SKU_TAKEN');
  });

  test.each([
    ['negative price', { sku: 'X-1', unitPrice: '-5' }],
    ['zero price', { sku: 'X-2', unitPrice: '0' }],
    ['three decimals', { sku: 'X-3', unitPrice: '1.234' }],
    ['rate over 100', { sku: 'X-4', gstRate: 150 }],
    ['bad HSN', { sku: 'X-5', hsnSac: 'AB' }],
    ['unknown field', { sku: 'X-6', discount: 5 }],
  ])('rejects %s', async (_l, over) => {
    const res = await admin.post('/api/products', newProduct(over));
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  test('admin updates a price; unknown id is 404', async () => {
    const list = await admin.get('/api/products');
    const p = list.body.products.find((x) => x.sku === 'PEN-BOX-10');
    const res = await admin.patch(`/api/products/${p.id}`, { unitPrice: 135 });
    expect(res.status).toBe(200);
    expect(res.body.product.unitPrice).toBe('135.00');
    expect((await admin.patch('/api/products/99999', { name: 'x' })).status).toBe(404);
  });

  test('updating one field does not touch others (no hidden defaults)', async () => {
    const list = await admin.get('/api/products?includeInactive=true');
    const p = list.body.products.find((x) => x.sku === 'PEN-BOX-10');
    await admin.patch(`/api/products/${p.id}`, { isActive: false });
    const res = await admin.patch(`/api/products/${p.id}`, { name: 'Pen Box Deluxe' });
    expect(res.body.product).toMatchObject({ name: 'Pen Box Deluxe', isActive: false });
  });

  test('an empty update is rejected', async () => {
    expect((await admin.patch('/api/products/1', {})).status).toBe(400);
  });

  test('deactivated products are hidden from customers but visible to admin', async () => {
    const list = await admin.get('/api/products?includeInactive=true');
    const p = list.body.products.find((x) => x.sku === 'PEN-BOX-10');
    await admin.patch(`/api/products/${p.id}`, { isActive: false });
    expect((await asha.get('/api/products')).body.products.find((x) => x.sku === 'PEN-BOX-10')).toBeUndefined();
    expect((await asha.get(`/api/products/${p.id}`)).status).toBe(404);
    const all = await admin.get('/api/products?includeInactive=true');
    expect(all.body.products.find((x) => x.sku === 'PEN-BOX-10').isActive).toBe(false);
  });
});

describe('addresses', () => {
  const addr = (o = {}) => ({ line1: '10 Station Road', city: 'Surat', stateCode: '24', pincode: '395003', ...o });

  test('a customer adds and lists their own addresses', async () => {
    const res = await asha.post('/api/addresses', addr());
    expect(res.status).toBe(201);
    const list = await asha.get('/api/addresses');
    expect(list.body.addresses.map((a) => a.city)).toEqual(expect.arrayContaining(['Surat', 'Ahmedabad']));
  });

  test('customers never see each other\'s addresses', async () => {
    const rohan = await loggedIn('rohan@example.com');
    const list = await rohan.get('/api/addresses');
    expect(list.body.addresses.every((a) => a.city !== 'Surat')).toBe(true);
  });

  test.each([
    ['bad pincode', { pincode: '123' }],
    ['unknown state code', { stateCode: '55' }],
    ['one-digit state code', { stateCode: '9' }],
  ])('rejects %s', async (_l, over) => {
    const res = await asha.post('/api/addresses', addr(over));
    expect(res.status).toBe(400);
  });

  test('deleting someone else\'s address is a 404', async () => {
    const rohan = await loggedIn('rohan@example.com');
    const rohanAddr = (await rohan.get('/api/addresses')).body.addresses[0];
    expect((await asha.delete(`/api/addresses/${rohanAddr.id}`)).status).toBe(404);
  });

  test('a customer deletes their own address', async () => {
    const created = (await asha.post('/api/addresses', addr({ city: 'Rajkot' }))).body.address;
    expect((await asha.delete(`/api/addresses/${created.id}`)).status).toBe(200);
  });
});
