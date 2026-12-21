// Double-submission protection for every write.
//
// A client sends an Idempotency-Key header (any unique string, e.g. a UUID made when the form
// opens). The first request with that key runs; its response is stored. If the same key arrives
// again (double click, network retry) the stored response is replayed and the action does NOT run
// a second time. The unique (key, customer) constraint decides who is first, even for two requests
// that arrive at the same instant.
//
//   same key, same request, first still running  -> 409 REQUEST_IN_PROGRESS (retry shortly)
//   same key, same request, finished             -> the original response, header Idempotent-Replay: true
//   same key, different body or URL              -> 422 IDEMPOTENCY_KEY_REUSED
//   handler failed with a 5xx                    -> key is released so the client may retry
//   first request died without answering         -> after 60s another request may take the key over
const crypto = require('crypto');
const db = require('../config/db');
const { AppError, badRequest } = require('../errors');

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const KEY_RE = /^[A-Za-z0-9_\-:.]{8,64}$/;
const STALE_SECONDS = 60;

// JSON with sorted keys, so {a:1,b:2} and {b:2,a:1} hash the same
function stableStringify(v) {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

const hashBody = (body) => crypto.createHash('sha256').update(stableStringify(body ?? {})).digest('hex');

async function idempotency(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();

  const key = req.get('Idempotency-Key');
  if (!key) {
    throw badRequest('IDEMPOTENCY_KEY_REQUIRED', 'Writes need an Idempotency-Key header (8-64 characters: letters, digits, _ - : .)');
  }
  if (!KEY_RE.test(key)) {
    throw badRequest('IDEMPOTENCY_KEY_INVALID', 'Idempotency-Key must be 8-64 characters: letters, digits, _ - : .');
  }

  const customerId = req.user.id;
  const endpoint = `${req.method} ${req.originalUrl.split('?')[0]}`;
  const requestHash = hashBody(req.body);

  let ownedId = null;
  for (let attempt = 0; attempt < 3 && ownedId === null; attempt += 1) {
    // eslint-disable-next-line no-await-in-loop
    const inserted = await db('idempotency_keys')
      .insert({ key, customer_id: customerId, endpoint, request_hash: requestHash })
      .onConflict(['key', 'customer_id']).ignore()
      .returning('id');
    if (inserted.length) {
      ownedId = inserted[0].id;
      break;
    }

    // eslint-disable-next-line no-await-in-loop
    const row = await db('idempotency_keys').where({ key, customer_id: customerId }).first();
    if (!row) continue; // released between our two queries: try again

    if (row.endpoint !== endpoint || row.request_hash !== requestHash) {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used for a different request');
    }
    if (row.status_code !== null) {
      res.set('Idempotent-Replay', 'true');
      return res.status(row.status_code).json(row.response_body);
    }
    // First request has not answered yet. Take over only if it looks dead.
    // eslint-disable-next-line no-await-in-loop
    const taken = await db('idempotency_keys')
      .where({ id: row.id }).whereNull('status_code')
      .whereRaw(`updated_at < now() - interval '${STALE_SECONDS} seconds'`)
      .update({ updated_at: db.fn.now() })
      .returning('id');
    if (taken.length) {
      ownedId = row.id;
      break;
    }
    res.set('Retry-After', '1');
    throw new AppError(409, 'REQUEST_IN_PROGRESS', 'The first request with this Idempotency-Key is still being processed');
  }
  if (ownedId === null) throw new AppError(409, 'REQUEST_IN_PROGRESS', 'Please retry in a moment');

  // We own the key. Capture the response (success or error) before it is sent.
  const originalSend = res.send.bind(res);
  res.send = (body) => {
    res.send = originalSend;
    const status = res.statusCode;
    let save;
    if (status >= 500) {
      save = db('idempotency_keys').where({ id: ownedId }).del(); // let the client retry
    } else {
      let parsed = null;
      try { parsed = typeof body === 'string' ? JSON.parse(body) : (body ?? null); } catch { parsed = null; }
      save = db('idempotency_keys').where({ id: ownedId }).update({
        status_code: status,
        response_body: parsed === null ? null : JSON.stringify(parsed),
        updated_at: db.fn.now(),
      });
    }
    save.catch((e) => console.error('idempotency save failed', e.message)).then(() => originalSend(body));
    return res;
  };
  return next();
}

module.exports = { idempotency, stableStringify, STALE_SECONDS };
