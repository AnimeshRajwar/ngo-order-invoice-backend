# API reference

Base URL `http://localhost:5000`. All bodies are JSON. Money is a string with two decimals (`"450.00"`).
Errors look like `{ "error": { "code": "CART_EMPTY", "message": "...", "details": ... } }`.

## How every write is protected

Every `POST`, `PUT`, `PATCH` and `DELETE` under `/api` needs:

1. **CSRF token.** `GET /api/csrf-token` returns `{ csrfToken }` and sets an httpOnly cookie. Send the token back in the `X-CSRF-Token` header. The token is tied to the login session, so call it again after login or logout (login and logout also return a fresh one). Missing or wrong: `403 CSRF_MISSING / CSRF_INVALID / CSRF_ORIGIN`.
2. **Idempotency key** (everything except register, login and logout). Send `Idempotency-Key: <unique string, 8-64 chars>`, for example a UUID created when the form opens. Sending the same request again with the same key replays the first answer (header `Idempotent-Replay: true`) and does not run the action twice.
   - missing or malformed key: `400`
   - same key, different body or URL: `422 IDEMPOTENCY_KEY_REUSED`
   - first request still running: `409 REQUEST_IN_PROGRESS` (retry in a second)

Register, login and logout have no key: register is protected by the unique email (a repeat is `409`), login and logout change no business data.

## Roles
`CUSTOMER` (registers themselves) and `ADMIN` (created by the seed). Customers only ever see their own data; other people's records answer `404`.

## Endpoints

### Auth
| Method | Path | Notes |
|---|---|---|
| POST | `/api/auth/register` | `{ name, email, password (8+, letter and digit), phone?, gstin?, isDonor? }` |
| POST | `/api/auth/login` | `{ email, password }` sets the session cookie, returns `{ user, csrfToken }` |
| POST | `/api/auth/logout` | |
| GET | `/api/auth/me` | |

### Catalogue and addresses
| Method | Path | Notes |
|---|---|---|
| GET | `/api/products`, `/api/products/:id` | admin: `?includeInactive=true` |
| POST | `/api/products` | admin. `{ sku, name, hsnSac, gstRate, unitPrice, isActive? }` |
| PATCH | `/api/products/:id` | admin. Old orders keep their snapshot |
| GET / POST | `/api/addresses` | `{ line1, city, stateCode (GST code, e.g. "24"), pincode, isBilling? }` |
| DELETE | `/api/addresses/:id` | `409` if an order uses it |

### Cart
| Method | Path | Notes |
|---|---|---|
| GET | `/api/cart` | lines with GST worked out and totals |
| POST | `/api/cart/items` | `{ productId, quantity }` adds to the quantity (max 1000 per line) |
| PATCH | `/api/cart/items/:productId` | `{ quantity }` sets it |
| DELETE | `/api/cart/items/:productId`, `/api/cart` | remove a line, clear the cart |

### Orders
| Method | Path | Notes |
|---|---|---|
| POST | `/api/orders` | checkout: `{ billingAddressId }`. Snapshots prices and rates |
| GET | `/api/orders`, `/api/orders/:id` | `?status=&limit=&offset=` (admin also `?customerId=`) |
| POST | `/api/orders/:id/pay` | `{ method: UPI/CARD/NETBANKING/CASH, providerRef? }` marks PAID and issues the invoice |
| POST | `/api/orders/:id/cancel` | only while CREATED |
| POST | `/api/orders/:id/fulfil` | admin, only PAID or PARTIALLY_REFUNDED |
| GET | `/api/orders/:id/invoice` | |
| POST | `/api/orders/:id/refunds` | `{ amount, reason }` full or partial |
| GET | `/api/orders/:id/refunds` | |

### Invoices, refunds, credit notes
| Method | Path | Notes |
|---|---|---|
| GET | `/api/invoices`, `/api/invoices/:id` | read only |
| GET | `/api/refunds`, `/api/refunds/:id` | `?status=PENDING/COMPLETED/FAILED` |
| POST | `/api/refunds/:id/approve` | admin. Issues the credit note |
| POST | `/api/refunds/:id/reject` | admin. `{ reason? }` |
| GET | `/api/credit-notes/:id` | |

## Order state machine

```
CREATED ──pay──> PAID ──fulfil──> FULFILLED
   │              │                   │
   └─cancel─> CANCELLED               │
                  └── refund requested ─> REFUND_PENDING <──┘ (also from PARTIALLY_REFUNDED)
REFUND_PENDING ── approved ──> PARTIALLY_REFUNDED or REFUNDED
               └─ rejected ──> the status it was in before
```
Illegal moves answer `409 INVALID_TRANSITION` with the list of allowed moves. A database trigger enforces the same table. Every move is logged in `order_status_history`.

## GST rules implemented

- **Supply type.** Place of supply is the billing address state. Same state as the seller (`SELLER_STATE_CODE`): CGST + SGST (half each, an odd paisa goes to SGST). Different state: IGST.
- **Rounding.** Tax is computed per line, half-up to the paisa, in integer paise. Invoice totals are the sum of the lines and must equal the order total.
- **Invoice number.** `INV/26-27/000123`: prefix, financial year (1 April to 31 March, IST), running number. At most 16 characters, unique, consecutive, restarts each year. The number is taken inside the same transaction that saves the invoice, so a failure never leaves a gap.
- **Refunds.** An issued invoice is never edited. Each approved refund gets a credit note (`CN/26-27/000001`) that reverses taxable value and tax in proportion to the amount refunded. Credit notes of one invoice add up to the invoice exactly.
- **Rates in the seed data are samples.** Confirm real HSN/SAC codes and rates with the NGO's accountant.

## Example session (curl)

```bash
curl -c jar -b jar localhost:5000/api/csrf-token                       # -> csrfToken
curl -c jar -b jar -H "X-CSRF-Token: $T" -H "Content-Type: application/json" \
     -d '{"email":"asha@example.com","password":"Password@123"}' localhost:5000/api/auth/login   # -> new csrfToken
curl -c jar -b jar -H "X-CSRF-Token: $T2" -H "Idempotency-Key: $(uuidgen)" -H "Content-Type: application/json" \
     -d '{"billingAddressId":2}' localhost:5000/api/orders
```
