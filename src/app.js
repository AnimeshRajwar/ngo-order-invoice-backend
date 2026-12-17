const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');

const app = express();

app.use(helmet()); // security headers
app.use(express.json()); // parse JSON request bodies
app.use(cookieParser()); // read cookies

// Health check route
app.get('/health', (req, res) => {
  res.status(200).json({ status: 'ok' });
});

module.exports = app;