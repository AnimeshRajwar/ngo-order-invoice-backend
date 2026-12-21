// CSRF protection for every write (POST, PUT, PATCH, DELETE).
//
// Signed double-submit token, bound to the login session:
//   1. GET /api/csrf-token creates a random nonce and a token  nonce.HMAC(secret, session + nonce)
//      and sets it in an httpOnly cookie. The same token is returned in the JSON body.
//   2. Every write must send the token back in the X-CSRF-Token header.
//   3. The server accepts it only if header == cookie AND the HMAC is valid for the CURRENT session.
// A forged cross-site request can neither read the token nor set the cookie, and a token taken
// from one login session is useless in another. As a second layer, a browser Origin header that
// does not match this server (or an allowed origin) is rejected.
const crypto = require('crypto');
const env = require('../config/env');
const { AppError } = require('../errors');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const COOKIE = 'csrf_token';
const HEADER = 'x-csrf-token';

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const hmac = (s) => crypto.createHmac('sha256', env.sessionSecret).update(s).digest('hex');

// Which session a token belongs to. Anonymous visitors share the 'anon' binding.
const bindingFor = (sessionValue) => (sessionValue ? sha256(sessionValue) : 'anon');

function createToken(sessionValue) {
  const nonce = crypto.randomBytes(32).toString('hex');
  return `${nonce}.${hmac(`${bindingFor(sessionValue)}.${nonce}`)}`;
}

function isValidToken(token, sessionValue) {
  if (typeof token !== 'string') return false;
  const [nonce, sig, extra] = token.split('.');
  if (!nonce || !sig || extra !== undefined) return false;
  const expected = hmac(`${bindingFor(sessionValue)}.${nonce}`);
  return safeEqual(sig, expected);
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a));
  const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// Sets the cookie and returns the token (also used by login/logout to rebind to the new session)
function issueToken(res, sessionValue) {
  const token = createToken(sessionValue);
  res.cookie(COOKIE, token, { httpOnly: true, sameSite: 'lax', secure: env.isProd, path: '/' });
  return token;
}

function originAllowed(req) {
  const origin = req.get('origin');
  if (!origin) return true; // non-browser clients (curl, server-to-server) send no Origin
  try {
    const { host } = new URL(origin);
    return host === req.get('host') || env.allowedOrigins.includes(origin);
  } catch {
    return false;
  }
}

function csrfProtection(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();

  if (!originAllowed(req)) {
    return next(new AppError(403, 'CSRF_ORIGIN', 'Request origin is not allowed'));
  }
  const header = req.get(HEADER);
  const cookie = req.cookies && req.cookies[COOKIE];
  if (!header || !cookie) {
    return next(new AppError(403, 'CSRF_MISSING', 'CSRF token missing. GET /api/csrf-token and send it in the X-CSRF-Token header'));
  }
  const session = req.cookies && req.cookies.session;
  if (!safeEqual(header, cookie) || !isValidToken(header, session)) {
    return next(new AppError(403, 'CSRF_INVALID', 'CSRF token is invalid or belongs to another session'));
  }
  return next();
}

module.exports = { csrfProtection, issueToken, createToken, isValidToken, COOKIE, HEADER };
