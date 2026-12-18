# NGO Order & Invoice Backend

Turns carts into orders and GST-compliant invoices for an NGO running rural education drives.

**Stack:** Node 22, Express, PostgreSQL, Knex (migrations), Jest + Supertest.

## Setup
```bash
cp .env.example .env
docker compose up -d              # starts Postgres (user postgres, password pw, db ngo_orders)
npm install
npm run migrate                   # create all 15 tables
npm run seed                      # load demo data
npm test
npm run dev
```
If you use `docker compose`, set `DATABASE_URL=postgres://postgres:pw@localhost:5432/ngo_orders` in `.env`.

Demo logins (seed data), password for all: `Password@123`
- `admin@ngo.example` (ADMIN)
- `asha@example.com` (donor, Gujarat, intra-state)
- `rohan@example.com` (donor, Maharashtra, inter-state)
- `accounts@brightfuture.example` (business buyer with GSTIN)

GST rates in the seed data are sample values for testing only.

## Docs
- `docs/er-diagram.png` - ER diagram
- `docs/schema.dbml` - schema source (paste into dbdiagram.io)

## Design rules
- Money is NUMERIC(12,2), never float.
- order_items snapshot price, HSN/SAC and GST rate at order time.
- Invoice numbers come from `invoice_sequences`, allocated atomically per financial year.
- Every write is CSRF-protected and idempotent (Idempotency-Key header).
- The database enforces the rules too: CHECK constraints on statuses, quantities, amounts,
  GSTIN format, and the CGST/SGST vs IGST split; UNIQUE on order, invoice and payment references;
  one invoice per order; one open cart per customer.

## Migrations
| File | Tables |
|---|---|
| 000001 | customers, addresses, products |
| 000002 | carts, cart_items |
| 000003 | orders, order_items, order_status_history |
| 000004 | payments, refunds |
| 000005 | invoice_sequences, invoices, invoice_lines, credit_notes |
| 000006 | idempotency_keys |

## Progress
- [x] Day 1: skeleton, schema design, ER diagram
- [x] Day 2: migrations (with constraints) and seed data, schema tests
- [ ] Day 3: auth and cart API
- [ ] Day 4: CSRF and idempotency
- [ ] Day 5: order state machine
- [ ] Day 6: GST invoicing
- [ ] Day 7: refunds and credit notes
- [ ] Day 8: tests, screenshots, submission
