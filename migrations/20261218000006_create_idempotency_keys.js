// idempotency_keys: makes write requests safe to retry / double-click

exports.up = async (knex) => {
  await knex.schema.createTable('idempotency_keys', (t) => {
    t.bigIncrements('id');
    t.string('key', 100).notNullable();
    t.bigInteger('customer_id').notNullable()
      .references('id').inTable('customers').onDelete('CASCADE');
    t.string('endpoint', 200).notNullable();
    t.specificType('request_hash', 'char(64)').notNullable(); // sha256 of the request body
    t.integer('status_code'); // null while the first request is still running
    t.jsonb('response_body');
    t.timestamps(true, true);
    t.unique(['key', 'customer_id']);
  });
};

exports.down = async (knex) => {
  await knex.schema.dropTableIfExists('idempotency_keys');
};
