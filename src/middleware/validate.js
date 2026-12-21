const { ZodError } = require('zod');
const { badRequest } = require('../errors');

// validate({ body, params, query }) with zod schemas. Parsed values land on req.valid.
module.exports = (schemas) => (req, res, next) => {
  try {
    req.valid = {};
    if (schemas.params) req.valid.params = schemas.params.parse(req.params);
    if (schemas.query) req.valid.query = schemas.query.parse(req.query);
    if (schemas.body) req.valid.body = schemas.body.parse(req.body ?? {});
    next();
  } catch (e) {
    if (e instanceof ZodError) {
      return next(badRequest('VALIDATION_ERROR', 'Invalid request', e.issues.map((i) => ({
        field: i.path.join('.'), message: i.message,
      }))));
    }
    next(e);
  }
};
