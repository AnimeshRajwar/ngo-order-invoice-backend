const pg = require('pg');
const knex = require('knex');
const config = require('../../knexfile');

// bigint ids and counts come back from PostgreSQL as strings; ours are small, so use numbers.
// (NUMERIC money columns stay strings on purpose, so no precision is lost.)
pg.types.setTypeParser(20, (v) => Number(v));

module.exports = knex(config);
