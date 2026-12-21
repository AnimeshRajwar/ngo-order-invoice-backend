const { AppError } = require('../errors');
const env = require('../config/env');

const notFoundHandler = (req, res, next) => next(new AppError(404, 'NOT_FOUND', `No route for ${req.method} ${req.path}`));

// Turns every error into { error: { code, message, details } }
// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
  if (err instanceof AppError) {
    return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
  }
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON' } });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' } });
  }
  // PostgreSQL constraint violations that slipped past the app checks
  if (err.code === '23505') {
    return res.status(409).json({ error: { code: 'DUPLICATE', message: 'This record already exists', details: err.constraint } });
  }
  if (err.code === '23503') {
    return res.status(409).json({ error: { code: 'IN_USE', message: 'Record is referenced by other data', details: err.constraint } });
  }
  if (err.code === '23514') {
    return res.status(422).json({ error: { code: 'CONSTRAINT_VIOLATION', message: 'Value breaks a database rule', details: err.constraint } });
  }
  if (!env.isTest || process.env.DEBUG_ERRORS) console.error(err);
  return res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Something went wrong' } });
};

module.exports = { notFoundHandler, errorHandler };
