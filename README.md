# NGO Order & Invoice Backend

Turns carts into orders and GST-compliant invoices for an NGO running rural education drives.

**Stack:** Node 22, Express 5, PostgreSQL, Knex (migrations), Zod (validation), Jest + Supertest.

**Deliverables**
- Order state machine, enforced in code and by a database trigger
- GST invoice numbering (consecutive per financial year) and CGST/SGST/IGST tax breakdown
- Refunds with credit notes that reverse tax in proportion
- **Every write is protected against CSRF and double submission** (see `docs/API.md`)

## Setup
```bash
cp .env.example .env
docker compose up -d              # PostgreSQL (user postgres, password pw, db ngo_orders)
npm install
npm run migrate                   # create tables, constraints and the status trigger
npm run seed                      # demo data
npm test                          # needs the database to be running
npm run dev                       # http://localhost:5000
```

Demo logins (seed data), password for all: `Password@123`
- `admin@ngo.example` (ADMIN)
- `asha@example.com` (donor in Gujarat: intra-state, CGST + SGST)
- `rohan@example.com` (donor in Maharashtra: inter-state, IGST)
- `accounts@brightfuture.example` (business buyer with a GSTIN)

GST rates in the seed data are sample values for testing only.

## Documentation
- `docs/er-diagram.png` ER diagram, `docs/schema.dbml` its source (paste into dbdiagram.io)
- `docs/API.md` endpoints, protection rules, state machine, GST rules
- `docs/test-run.png` output of the full test run

## How it is built
| Area | Files |
|---|---|
| Schema | `migrations/` (8 files), `seeds/` |
| CSRF | `src/middleware/csrf.js` |
| Double submission | `src/middleware/idempotency.js` |
| Auth and roles | `src/middleware/auth.js`, `src/routes/auth.js` |
| Order state machine | `src/services/orderStateMachine.js`, migration 000007 |
| Checkout, payment | `src/services/orderService.js`, `paymentService.js` |
| GST invoices | `src/services/invoiceService.js`, `src/utils/gst.js` |
| Refunds, credit notes | `src/services/refundService.js` |

Design rules: money is `NUMERIC(12,2)` in the database and integer paise in code; order items snapshot price, HSN/SAC and GST rate; the database enforces the important rules itself (CHECK, UNIQUE, partial unique indexes, trigger).

## Known limits
- The payment gateway is a mock. A real one would confirm payments from a webhook and run the same transaction.
- Sessions are stateless signed cookies (8 hours), so logout clears the cookie but cannot revoke a copied one.
- An idempotency key saved after the action commits could, if the server crashed between the two, be retried after 60 seconds; the order, payment and refund rules (state machine, unique constraints) still stop a second action.
- Invoices are JSON; there is no PDF rendering.
