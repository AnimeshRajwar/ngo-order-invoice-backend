// carts, cart_items

exports.up = async (knex) => {
  await knex.schema.createTable('carts', (t) => {
    t.bigIncrements('id');
    t.bigInteger('customer_id').notNullable()
      .references('id').inTable('customers').onDelete('CASCADE');
    t.string('status', 20).notNullable().defaultTo('OPEN');
    t.timestamps(true, true);
    t.index('customer_id');
  });
  await knex.raw(
    `ALTER TABLE carts ADD CONSTRAINT carts_status_chk CHECK (status IN ('OPEN','CHECKED_OUT'))`
  );
  // A customer can have only one open cart at a time
  await knex.raw(
    `CREATE UNIQUE INDEX carts_one_open_per_customer ON carts (customer_id) WHERE status = 'OPEN'`
  );

  await knex.schema.createTable('cart_items', (t) => {
    t.bigIncrements('id');
    t.bigInteger('cart_id').notNullable()
      .references('id').inTable('carts').onDelete('CASCADE');
    t.bigInteger('product_id').notNullable()
      .references('id').inTable('products').onDelete('RESTRICT');
    t.integer('quantity').notNullable();
    t.timestamps(true, true);
    t.unique(['cart_id', 'product_id']);
  });
  await knex.raw(
    `ALTER TABLE cart_items ADD CONSTRAINT cart_items_qty_chk CHECK (quantity > 0)`
  );
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('cart_items');
  await knex.schema.dropTableIfExists('carts');
};
