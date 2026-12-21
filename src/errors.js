// One error type for everything the API reports on purpose.
class AppError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

module.exports = {
  AppError,
  badRequest: (code, msg, details) => new AppError(400, code, msg, details),
  unauthorized: (msg = 'Login required') => new AppError(401, 'UNAUTHENTICATED', msg),
  forbidden: (code = 'FORBIDDEN', msg = 'You are not allowed to do this') => new AppError(403, code, msg),
  notFound: (what = 'Resource') => new AppError(404, 'NOT_FOUND', `${what} not found`),
  conflict: (code, msg, details) => new AppError(409, code, msg, details),
  unprocessable: (code, msg, details) => new AppError(422, code, msg, details),
};
