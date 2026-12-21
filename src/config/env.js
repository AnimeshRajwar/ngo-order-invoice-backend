require('dotenv').config({ quiet: true });

const nodeEnv = process.env.NODE_ENV || 'development';
const isProd = nodeEnv === 'production';

if (isProd && !process.env.SESSION_SECRET) {
  throw new Error('SESSION_SECRET must be set in production');
}

module.exports = {
  nodeEnv,
  isProd,
  isTest: nodeEnv === 'test',
  sessionSecret: process.env.SESSION_SECRET || 'dev-only-secret-change-me',
  sellerGstin: process.env.SELLER_GSTIN || '24ABCDE1234F1Z5',
  sellerStateCode: process.env.SELLER_STATE_CODE || '24',
  // Extra origins allowed to call the API from a browser (comma separated), e.g. a React dev server
  allowedOrigins: (process.env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean),
};
