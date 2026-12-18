// customers, addresses, products

exports.up = async (knex) => {
  await knex.schema.createTable('customers', (t) => {
    t.bigIncrements('id');
    t.string('name', 150).notNullable();
    t.string('email', 255).notNullable().unique();
    t.string('phone', 20);
    t.string('gstin', 15); // only for business buyers
    t.boolean('is_donor').notNullable().defaultTo(false);
    t.string('password_hash', 255).notNullable();
    t.string('role', 20).notNullable().defaultTo('CUSTOMER');
    t.timestamps(true, true);
  });
  await knex.raw(
    `ALTER TABLE customers ADD CONSTRAINT customers_role_chk CHECK (role IN ('ADMIN','CUSTOMER'))`
  );
  await knex.raw(
    `ALTER TABLE customers ADD CONSTRAINT customers_gstin_chk
     CHECK (gstin IS NULL OR gstin ~ '^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$')`
  );

  await knex.schema.createTable('addresses', (t) => {
    t.bigIncrements('id');
    t.bigInteger('customer_id').notNullable()
      .references('id').inTable('customers').onDelete('CASCADE');
    t.string('line1', 255).notNullable();
    t.string('city', 100).notNullable();
    t.specificType('state_code', 'char(2)').notNullable(); // GST state code, e.g. 24
    t.specificType('pincode', 'char(6)').notNullable();
    t.boolean('is_billing').notNullable().defaultTo(false);
    t.timestamps(true, true);
    t.index('customer_id');
  });
  await knex.raw(
    `ALTER TABLE addresses ADD CONSTRAINT addresses_state_chk CHECK (state_code ~ '^[0-9]{2}$')`
  );
  await knex.raw(
    `ALTER TABLE addresses ADD CONSTRAINT addresses_pincode_chk CHECK (pincode ~ '^[0-9]{6}$')`
  );

  await knex.schema.createTable('products', (t) => {
    t.bigIncrements('id');
    t.string('sku', 50).notNullable().unique();
    t.string('name', 200).notNullable();
    t.string('hsn_sac', 8).notNullable();
    t.decimal('gst_rate', 5, 2).notNullable();
    t.decimal('unit_price', 12, 2).notNullable();
    t.boolean('is_active').notNullable().defaultTo(true);
    t.timestamps(true, true);
  });
  await knex.raw(
    `ALTER TABLE products ADD CONSTRAINT products_gst_rate_chk CHECK (gst_rate >= 0 AND gst_rate <= 100)`
  );
  await knex.raw(
    `ALTER TABLE products ADD CONSTRAINT products_price_chk CHECK (unit_price >= 0)`
  );
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('products');
  await knex.schema.dropTableIfExists('addresses');
  await knex.schema.dropTableIfExists('customers');
};
