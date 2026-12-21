const jwt = require('jsonwebtoken');
const db = require('../config/db');
const env = require('../config/env');
const { unauthorized, forbidden } = require('../errors');

const COOKIE = 'session';
const SESSION_HOURS = 8;

function signSession(user) {
  return jwt.sign({ sub: String(user.id), role: user.role }, env.sessionSecret, {
    expiresIn: `${SESSION_HOURS}h`,
  });
}

function setSessionCookie(res, token) {
  res.cookie(COOKIE, token, {
    httpOnly: true, sameSite: 'lax', secure: env.isProd, maxAge: SESSION_HOURS * 3600 * 1000, path: '/',
  });
}

function clearSessionCookie(res) {
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: 'lax', secure: env.isProd, path: '/' });
}

// Loads the logged-in user into req.user, or answers 401
async function authenticate(req, res, next) {
  const token = req.cookies && req.cookies[COOKIE];
  if (!token) return next(unauthorized());
  let payload;
  try {
    payload = jwt.verify(token, env.sessionSecret);
  } catch {
    return next(unauthorized('Session expired or invalid'));
  }
  // Read the user fresh so role changes and deleted accounts take effect immediately
  const user = await db('customers').where({ id: payload.sub }).first('id', 'name', 'email', 'role', 'gstin');
  if (!user) return next(unauthorized('Account no longer exists'));
  req.user = user;
  return next();
}

const requireRole = (role) => (req, res, next) =>
  (req.user && req.user.role === role ? next() : next(forbidden('FORBIDDEN', `${role} access required`)));

module.exports = { authenticate, requireRole, signSession, setSessionCookie, clearSessionCookie };
