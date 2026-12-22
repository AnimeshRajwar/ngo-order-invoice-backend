const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');
const { csrfProtection } = require('./middleware/csrf');
const csrfRoutes = require('./routes/csrf');
const authRoutes = require('./routes/auth');
const { authenticate } = require('./middleware/auth');
const { idempotency } = require('./middleware/idempotency');

const app = express();

app.disable('x-powered-by');
app.use(helmet()); // security headers
app.use(express.json({ limit: '100kb' })); // parse JSON request bodies
app.use(cookieParser()); // read cookies

// Health check route
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

// Every write under /api needs a valid CSRF token (reads are exempt)
app.use('/api', csrfProtection);
app.use('/api', csrfRoutes);
app.use('/api/auth', authRoutes); // register, login, logout: public

// Everything below this line needs a logged-in user
app.use('/api', authenticate);
// ...and every write needs an Idempotency-Key, so a double click or retry cannot run an action twice
app.use('/api', idempotency);

app.use('/api/products', require('./routes/products'));
app.use('/api/addresses', require('./routes/addresses'));
app.use('/api/cart', require('./routes/cart'));
app.use('/api/orders', require('./routes/orders'));
app.use('/api/invoices', require('./routes/invoices'));
const { refundRouter, creditNoteRouter } = require('./routes/refunds');

app.use('/api/refunds', refundRouter);
app.use('/api/credit-notes', creditNoteRouter);

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
