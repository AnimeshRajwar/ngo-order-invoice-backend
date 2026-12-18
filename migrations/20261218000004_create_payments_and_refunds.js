// payments, refunds

exports.up = async (knex) => {
  await knex.schema.createTable('payments', (t) => {
    t.bigIncrements('id');
    t.bigInteger('order_id').notNullable()
      .references('id').inTable('orders').onDelete('RESTRICT');
    t.decimal('amount', 12, 2).notNullable();
    t.string('method', 30).notNullable();
    t.string('provider_ref', 100).notNullable().unique(); // blocks duplicate payment records
    t.string('status', 20).notNullable().defaultTo('PENDING');
    t.timestamps(true, true);
    t.index('order_id');
  });
  await knex.raw(
    `ALTER TABLE payments ADD CONSTRAINT payments_status_chk CHECK (status IN ('PENDING','SUCCESS','FAILED'))`
  );
  await knex.raw(`ALTER TABLE payments ADD CONSTRAINT payments_amount_chk CHECK (amount > 0)`);

  await knex.schema.createTable('refunds', (t) => {
    t.bigIncrements('id');
    t.bigInteger('order_id').notNullable()
      .references('id').inTable('orders').onDelete('RESTRICT');
    t.bigInteger('payment_id').notNullable()
      .references('id').inTable('payments').onDelete('RESTRICT');
    t.decimal('amount', 12, 2).notNullable();
    t.text('reason').notNullable();
    t.string('status', 20).notNullable().defaultTo('PENDING');
    t.string('idempotency_key', 100).notNullable().unique(); // blocks double refunds
    t.timestamps(true, true);
    t.index('order_id');
  });
  await knex.raw(
    `ALTER TABLE refunds ADD CONSTRAINT refunds_status_chk CHECK (status IN ('PENDING','COMPLETED','FAILED'))`
  );
  await knex.raw(`ALTER TABLE refunds ADD CONSTRAINT refunds_amount_chk CHECK (amount > 0)`);
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('refunds');
  await knex.schema.dropTableIfExists('payments');
};
