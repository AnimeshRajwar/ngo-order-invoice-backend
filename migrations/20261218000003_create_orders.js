// orders, order_items, order_status_history

const ORDER_STATUSES = [
  'CREATED', 'PAID', 'FULFILLED', 'CANCELLED',
  'REFUND_PENDING', 'PARTIALLY_REFUNDED', 'REFUNDED',
];
const list = (a) => a.map((s) => `'${s}'`).join(',');

exports.up = async (knex) => {
  await knex.schema.createTable('orders', (t) => {
    t.bigIncrements('id');
    t.string('order_no', 30).notNullable().unique();
    t.bigInteger('customer_id').notNullable()
      .references('id').inTable('customers').onDelete('RESTRICT');
    t.bigInteger('billing_address_id').notNullable()
      .references('id').inTable('addresses').onDelete('RESTRICT');
    t.specificType('place_of_supply', 'char(2)').notNullable();
    t.string('status', 30).notNullable().defaultTo('CREATED');
    t.decimal('subtotal', 12, 2).notNullable();
    t.decimal('tax_total', 12, 2).notNullable();
    t.decimal('grand_total', 12, 2).notNullable();
    t.timestamps(true, true);
    t.index('customer_id');
    t.index('status');
  });
  await knex.raw(
    `ALTER TABLE orders ADD CONSTRAINT orders_status_chk CHECK (status IN (${list(ORDER_STATUSES)}))`
  );
  await knex.raw(
    `ALTER TABLE orders ADD CONSTRAINT orders_amounts_chk
     CHECK (subtotal >= 0 AND tax_total >= 0 AND grand_total = subtotal + tax_total)`
  );

  await knex.schema.createTable('order_items', (t) => {
    t.bigIncrements('id');
    t.bigInteger('order_id').notNullable()
      .references('id').inTable('orders').onDelete('CASCADE');
    t.bigInteger('product_id').notNullable()
      .references('id').inTable('products').onDelete('RESTRICT');
    t.integer('quantity').notNullable();
    // Snapshots copied from the product at order time
    t.decimal('unit_price', 12, 2).notNullable();
    t.string('hsn_sac', 8).notNullable();
    t.decimal('gst_rate', 5, 2).notNullable();
    t.decimal('taxable_value', 12, 2).notNullable();
    t.timestamps(true, true);
    t.index('order_id');
  });
  await knex.raw(
    `ALTER TABLE order_items ADD CONSTRAINT order_items_chk
     CHECK (quantity > 0 AND unit_price >= 0 AND taxable_value >= 0 AND gst_rate >= 0)`
  );

  await knex.schema.createTable('order_status_history', (t) => {
    t.bigIncrements('id');
    t.bigInteger('order_id').notNullable()
      .references('id').inTable('orders').onDelete('CASCADE');
    t.string('from_status', 30);
    t.string('to_status', 30).notNullable();
    t.bigInteger('actor_id').references('id').inTable('customers').onDelete('SET NULL');
    t.text('reason');
    t.timestamp('created_at', { useTz: true }).notNullable().defaultTo(knex.fn.now());
    t.index('order_id');
  });
  await knex.raw(
    `ALTER TABLE order_status_history ADD CONSTRAINT osh_status_chk
     CHECK (to_status IN (${list(ORDER_STATUSES)})
            AND (from_status IS NULL OR from_status IN (${list(ORDER_STATUSES)})))`
  );
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('order_status_history');
  await knex.schema.dropTableIfExists('order_items');
  await knex.schema.dropTableIfExists('orders');
};
