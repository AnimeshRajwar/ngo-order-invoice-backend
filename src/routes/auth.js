const express = require('express');
const bcrypt = require('bcryptjs');
const { z } = require('zod');
const db = require('../config/db');
const validate = require('../middleware/validate');
const { issueToken } = require('../middleware/csrf');
const {
  authenticate, signSession, setSessionCookie, clearSessionCookie,
} = require('../middleware/auth');
const { AppError, unauthorized } = require('../errors');

const router = express.Router();

const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const registerSchema = z.object({
  name: z.string().trim().min(1).max(150),
  email: z.string().trim().toLowerCase().email().max(255),
  password: z.string().min(8).max(72)
    .regex(/[A-Za-z]/, 'Password needs a letter').regex(/[0-9]/, 'Password needs a digit'),
  phone: z.string().regex(/^[0-9]{10}$/, 'Phone must be 10 digits').optional(),
  gstin: z.string().toUpperCase().regex(GSTIN_RE, 'Invalid GSTIN').optional(),
  isDonor: z.boolean().default(false),
}).strict();

const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(72),
}).strict();

const publicUser = (u) => ({
  id: Number(u.id), name: u.name, email: u.email, role: u.role,
  gstin: u.gstin || null, isDonor: u.is_donor ?? undefined,
});

// A hash to compare against when the email is unknown, so login takes the same time either way
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 10);

// POST /api/auth/register. Always creates a CUSTOMER; admins are created by seeding only.
// Double submit is safe here: the unique email constraint turns a repeat into a 409.
router.post('/register', validate({ body: registerSchema }), async (req, res) => {
  const b = req.valid.body;
  const passwordHash = await bcrypt.hash(b.password, 10);
  try {
    const [user] = await db('customers').insert({
      name: b.name, email: b.email, phone: b.phone || null, gstin: b.gstin || null,
      is_donor: b.isDonor, password_hash: passwordHash, role: 'CUSTOMER',
    }).returning(['id', 'name', 'email', 'role', 'gstin', 'is_donor']);
    res.status(201).json({ user: publicUser(user) });
  } catch (e) {
    if (e.code === '23505') throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
    throw e;
  }
});

// POST /api/auth/login. Sets the session cookie. Returns a fresh csrfToken bound to the new session.
router.post('/login', validate({ body: loginSchema }), async (req, res) => {
  const { email, password } = req.valid.body;
  const user = await db('customers').where({ email }).first();
  const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH);
  if (!user || !ok) throw unauthorized('Wrong email or password');

  const token = signSession(user);
  setSessionCookie(res, token);
  const csrfToken = issueToken(res, token); // the session changed, so the old CSRF token is now invalid
  res.json({ user: publicUser(user), csrfToken });
});

// POST /api/auth/logout. Clears the session and returns an anonymous csrfToken.
router.post('/logout', (req, res) => {
  clearSessionCookie(res);
  const csrfToken = issueToken(res, undefined);
  res.json({ message: 'Logged out', csrfToken });
});

// GET /api/auth/me
router.get('/me', authenticate, (req, res) => {
  res.json({ user: publicUser(req.user) });
});

module.exports = router;
