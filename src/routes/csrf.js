const express = require('express');
const { issueToken } = require('../middleware/csrf');

const router = express.Router();

// GET /api/csrf-token -> { csrfToken }. Call again after login or logout (the session changed).
router.get('/csrf-token', (req, res) => {
  const csrfToken = issueToken(res, req.cookies && req.cookies.session);
  res.json({ csrfToken });
});

module.exports = router;
