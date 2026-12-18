// invoice_sequences, invoices, invoice_lines, credit_notes

exports.up = async (knex) => {
  await knex.schema.createTable('invoice_sequences', (t) => {
    t.bigIncrements('id');
    t.specificType('financial_year', 'char(7)').notNullable(); // e.g. 2026-27
    t.string('series_prefix', 4).notNullable(); // INV for invoices, CN for credit notes
    t.integer('last_number').notNullable().defaultTo(0);
    t.timestamps(true, true);
    t.unique(['financial_year', 'series_prefix']);
  });
  await knex.raw(
    `ALTER TABLE invoice_sequences ADD CONSTRAINT invseq_fy_chk CHECK (financial_year ~ '^[0-9]{4}-[0-9]{2}$')`
  );
  await knex.raw(`ALTER TABLE invoice_sequences ADD CONSTRAINT invseq_num_chk CHECK (last_number >= 0)`);

  await knex.schema.createTable('invoices', (t) => {
    t.bigIncrements('id');
    t.string('invoice_no', 16).notNullable().unique(); // GST limit: 16 characters
    t.bigInteger('order_id').notNullable().unique() // one invoice per order
      .references('id').inTable('orders').onDelete('RESTRICT');
    t.specificType('financial_year', 'char(7)').notNullable();
    t.string('seller_gstin', 15).notNullable();
    t.string('buyer_gstin', 15);
    t.string('supply_type', 10).notNullable();
    t.decimal('taxable_total', 12, 2).notNullable();
    t.decimal('cgst', 12, 2).notNullable().defaultTo(0);
    t.decimal('sgst', 12, 2).notNullable().defaultTo(0);
    t.decimal('igst', 12, 2).notNullable().defaultTo(0);
    t.decimal('total', 12, 2).notNullable();
    t.timestamps(true, true);
  });
  await knex.raw(
    `ALTER TABLE invoices ADD CONSTRAINT invoices_supply_chk CHECK (supply_type IN ('INTRA','INTER'))`
  );
  // Intra-state: CGST + SGST only. Inter-state: IGST only.
  await knex.raw(
    `ALTER TABLE invoices ADD CONSTRAINT invoices_tax_split_chk CHECK (
       (supply_type = 'INTRA' AND igst = 0) OR (supply_type = 'INTER' AND cgst = 0 AND sgst = 0))`
  );
  await knex.raw(
    `ALTER TABLE invoices ADD CONSTRAINT invoices_total_chk CHECK (total = taxable_total + cgst + sgst + igst)`
  );

  await knex.schema.createTable('invoice_lines', (t) => {
    t.bigIncrements('id');
    t.bigInteger('invoice_id').notNullable()
      .references('id').inTable('invoices').onDelete('CASCADE');
    t.bigInteger('order_item_id').notNullable()
      .references('id').inTable('order_items').onDelete('RESTRICT');
    t.string('description', 255).notNullable();
    t.string('hsn_sac', 8).notNullable();
    t.integer('quantity').notNullable();
    t.decimal('taxable_value', 12, 2).notNullable();
    t.decimal('gst_rate', 5, 2).notNullable();
    t.decimal('cgst', 12, 2).notNullable().defaultTo(0);
    t.decimal('sgst', 12, 2).notNullable().defaultTo(0);
    t.decimal('igst', 12, 2).notNullable().defaultTo(0);
    t.timestamps(true, true);
    t.index('invoice_id');
  });
  await knex.raw(`ALTER TABLE invoice_lines ADD CONSTRAINT invlines_qty_chk CHECK (quantity > 0)`);

  await knex.schema.createTable('credit_notes', (t) => {
    t.bigIncrements('id');
    t.string('credit_note_no', 16).notNullable().unique();
    t.bigInteger('invoice_id').notNullable()
      .references('id').inTable('invoices').onDelete('RESTRICT');
    t.bigInteger('refund_id').notNullable().unique() // one credit note per refund
      .references('id').inTable('refunds').onDelete('RESTRICT');
    t.decimal('taxable_value', 12, 2).notNullable();
    t.decimal('cgst', 12, 2).notNullable().defaultTo(0);
    t.decimal('sgst', 12, 2).notNullable().defaultTo(0);
    t.decimal('igst', 12, 2).notNullable().defaultTo(0);
    t.timestamps(true, true);
    t.index('invoice_id');
  });
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('credit_notes');
  await knex.schema.dropTableIfExists('invoice_lines');
  await knex.schema.dropTableIfExists('invoices');
  await knex.schema.dropTableIfExists('invoice_sequences');
};
