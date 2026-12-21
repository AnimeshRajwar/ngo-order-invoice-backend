const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');
const { notFoundHandler, errorHandler } = require('./middleware/errorHandler');

const app = express();

app.disable('x-powered-by');
app.use(helmet()); // security headers
app.use(express.json({ limit: '100kb' })); // parse JSON request bodies
app.use(cookieParser()); // read cookies

// Health check route
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

app.use(notFoundHandler);
app.use(errorHandler);

module.exports = app;
