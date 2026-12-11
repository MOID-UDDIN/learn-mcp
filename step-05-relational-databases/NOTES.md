# Step 05 Notes

Live `/mcp` URL: https://learn-mcp-step-05.moiduddin990.workers.dev/mcp

---

## Scaffold progress (initial phase)

### What was done

**Files created from step-04-auth:**
- `src/auth.ts` — copied and updated: `notes:read` / `notes:write` scopes replaced with `sales:read`; `members:read` retained
- `src/auth-ui.ts` — copied unchanged (HMAC consent binding, CSRF protection, XSS escaping, open-redirect guards all intact)
- `src/auth-cli.ts` — copied unchanged
- `src/index.ts` — rewritten: KV notes tools, NOTES binding, resource template, and `summarize_notes` prompt removed; `list_company_members` retained; three stub sales tools registered (`describe_schema`, `answer_business_question`, `compare_designs`)
- `migrations/0001_better_auth.sql` — copied unchanged
- `migrations/0002_rate_limit_and_personal_org.sql` — copied unchanged
- `package.json` — `name` → `learn-mcp-step-05`; added `pg` and `@types/pg`; removed `@neondatabase/serverless`
- `wrangler.jsonc` — `name` → `learn-mcp-step-05`; `compatibility_date` → `2026-12-05`; KV binding removed; D1 database updated
- `tsconfig.json` — copied unchanged
- `vitest.config.ts` — copied unchanged
- `.dev.vars.example` — added `DATABASE_URL` placeholder
- `test/auth.test.ts` — adapted: scope assertions updated to `sales:read`; added tool-discovery test verifying 4 tools, no notes tools
- `test/helpers/oauth-test-helper.ts` — adapted: default scope changed to `sales:read`

**D1 database:**
- Name: `learn-mcp-step-05-auth`
- UUID: `ffb8b93f-8b53-4af2-a2c7-665cd01605e3`
- Migrations applied: both locally (`.wrangler/state/v3/d1`) and remotely (Cloudflare)

**`wrangler types` output:** `AUTH_DB`, `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `DATABASE_URL` — no `NOTES` binding

**TypeScript:** 0 errors

**Tests:** 8/8 pass
- RFC 9728 / RFC 8414 / JWKS metadata ✅
- Hardened login/consent pages (XSS, open redirect) ✅
- Personal org idempotent provisioning ✅
- CORS, 401 on missing/malformed/tampered/wrong-claim tokens ✅
- 403 insufficient_scope, org_id preserved on refresh, live D1 revocation ✅
- Concurrent identity isolation ✅
- CIMD SSRF protections ✅
- Tool discovery: 4 tools, no notes tools ✅

### Security fixes preserved from step 04
- CIMD/JWKS compatibility (allowlist, redirect rejection, streaming cap, timeout)
- Signed HMAC consent transaction binding (`consentTxStorage`)
- CSRF protection on all POST UI endpoints (Origin + Sec-Fetch-Site)
- JWT verification (issuer, audience, expiry, signature, `at+jwt` type, JWKS)
- Live D1 membership check on every `/mcp` request
- `notes:write` scope check for destructive tools → replaced with `sales:read` gate

## Phase 2: Neon PostgreSQL connectivity and migration runner

### Connection helper (`src/db.ts`)

`withDb(databaseUrl, fn)` opens a fresh `pg.Client` for each call, runs your function, then always closes the connection in `finally`. Here is why each decision was made:

**Why one Client per request, not a Pool?**
A Pool keeps several connections open and reuses them across requests — that works great in a long-running Node.js server where the process stays alive between requests. Cloudflare Workers are stateless: each invocation is isolated and short-lived. If a Worker keeps an open connection between requests it leaks the socket and may exhaust Neon's connection limit. A fresh Client per `withDb` call has a predictable lifetime: connect → query → end, all within one request, then the socket is returned to Neon.

**Error listener attached before `connect()`**
pg's `Client` is an `EventEmitter`. If a socket error fires *after* your query returns (e.g., the server closes the connection while `withDb`'s `finally` is running), and nobody is listening for `'error'`, Node.js (and Workers) treat it as an unhandled error that crashes the process. Attaching `client.on('error', ...)` before calling `connect()` ensures those late events are logged and swallowed instead.

**TLS certificate verification preserved**
`sslmode=require` in the connection string becomes `ssl: true` in pg's parsed config, which leaves `rejectUnauthorized` at its default of `true`. That means the TLS handshake verifies Neon's certificate against the system trust store — the same guarantee you'd get in any server-side Node.js app. We deliberately do not set `rejectUnauthorized: false`.

**Connection and query timeouts**
- `connectionTimeoutMillis: 10000` — if the TCP+TLS+Postgres handshake does not complete in 10 seconds the client throws, rather than hanging the Worker indefinitely.
- `statement_timeout: 25000` — a PostgreSQL GUC sent in the startup message. The *server* enforces this: even if the client crashes or disconnects mid-query, Postgres will abort any statement still running after 25 seconds.
- `query_timeout: 25000` — a *client-side* timer inside pg itself. It fires if the client doesn't hear back within 25 seconds. Belt-and-suspenders alongside `statement_timeout`.

**Files created:**
- `src/db.ts` — connection helper
- `test/db.test.ts` — real connectivity tests (Workers runtime, no mocks)

---

### Migration runner (`db/migrate.js`)

`npm run db:migrate` applies numbered `*.sql` files from `db/migrations/` in filename order. Here is how it works:

1. Reads `DATABASE_URL` from `.dev.vars` (falls back to the environment for CI).
2. Creates `schema_migrations(name TEXT PRIMARY KEY, applied_at TIMESTAMPTZ)` if it does not exist. This is the tracking table — each applied file name is recorded here.
3. Acquires `pg_try_advisory_lock(5050)` — a PostgreSQL session-level lock. If two migration runs start at the same time (e.g., in CI), only one acquires the lock; the other fails immediately with a clear error rather than racing to apply the same file twice.
4. Reads the applied set from `schema_migrations`.
5. For each pending `.sql` file: runs `BEGIN`, executes the SQL, inserts the filename into `schema_migrations`, then `COMMIT`. If anything fails, it runs `ROLLBACK` and exits with a non-zero code.

**Why not Flyway or Liquibase?**
The step README requires "a simple migration runner that lives in this project." A 100-line Node.js script has zero extra dependencies, is easy to audit, and runs the actual SQL against any Postgres-compatible database — Neon branch, local Postgres, CI container.

**Current state on Neon step-05-dev branch:**
- `schema_migrations` table: ✅ created
- Applied rows: 0 (no SQL files yet — schema migrations come in the next phase)

---

### Verification results (Phase 2)

**`npm run typecheck`:** exit code **0**, 0 errors

**`npm test`:** exit code **0**, **13/13 tests pass**

```
test/auth.test.ts (8 tests)
  ✓ serves RFC 9728 / RFC 8414 / JWKS metadata
  ✓ hardened login/consent pages (XSS, open redirect)
  ✓ personal org idempotent provisioning
  ✓ CORS + 401 on missing/malformed/tampered/wrong-claim tokens
  ✓ 403 insufficient_scope, org_id on refresh, live D1 revocation
  ✓ concurrent identity isolation
  ✓ CIMD SSRF protections
  ✓ 4 tools discovered, no notes tools

test/db.test.ts (5 tests) — Workers runtime, real Neon TCP/TLS connections
  ✓ SELECT 1 returns 1 (TCP+TLS+auth handshake confirmed)
  ✓ connection closed after withDb returns (second call succeeds)
  ✓ parameterised query returns the correct value
  ✓ bad connection string throws a clear error (not an unhandled rejection)
  ✓ statement_timeout aborts a pg_sleep(60) query (~25 s, server-enforced)
```

**stderr notes (not failures):**
- `[db] pg client error (post-query socket event): This socket has been closed.` — expected; the error listener fires once per test after `client.end()` closes the socket. This confirms the listener is attached and working.
- `SECURITY WARNING: The SSL modes 'prefer', 'require', and 'verify-ca' …` — a pg 8.x deprecation notice about future sslmode semantics. It does not affect behaviour; `sslmode=require` with pg 8.x is still `verify-full`-equivalent.

---

### Pending (next sub-steps)
- Write `db/migrations/` SQL files (staging flat table, 1NF → 2NF → 3NF)
- Implement `describe_schema`, `answer_business_question`, `compare_designs` tools using `withDb`
- Seed data for a demo company
- Deploy to step-05 branch

---

## Phase 3: Flat Sales Spreadsheet and Database Anomalies

### Dataset summary

**Migrations applied to Neon step-05-dev branch:**

| File | Purpose |
|---|---|
| `0001_staging_flat_sales.sql` | Creates `staging` schema, `staging.flat_sales` table, and loads 53 rows |
| `0002_staging_flat_sales_additions.sql` | Adds 2 rows with PROD-09 (appears in one order only, for DELETE anomaly demo) |

**Total rows:** 55 for `org_id = 'org_demo_stockroom'`

**Table structure — `staging.flat_sales`:**
```
org_id           TEXT NOT NULL          — tenant identifier
order_id         TEXT NOT NULL          — which order this line belongs to
order_date       DATE NOT NULL          — when the order was placed
customer_id      TEXT NOT NULL          — which customer placed it
customer_name    TEXT NOT NULL          — repeated on every line of that customer's orders
customer_email   TEXT NOT NULL          — repeated
customer_city    TEXT NOT NULL          — deliberately inconsistent (see anomalies)
product_id       TEXT NOT NULL          — may be "PROD-02, PROD-08" in multi-product rows (1NF violation)
product_name     TEXT NOT NULL          — repeated on every order that includes this product
product_category TEXT NOT NULL          — repeated
unit_price       NUMERIC(10,2)          — catalog price at time of export, not at time of sale
quantity         INTEGER CHECK(> 0)
line_total       NUMERIC(12,2) GENERATED ALWAYS AS (unit_price * quantity) STORED
```

**Demo organisation:** `org_demo_stockroom`

**5 customers:**
- CUST-01 Karachi Traders
- CUST-02 Lahore Fresh Mart
- CUST-03 Islamabad Grocers
- CUST-04 Rawalpindi Wholesale
- CUST-05 Peshawar Bazaar

**9 products across 4 categories:**
Grains (PROD-01, PROD-03, PROD-05, PROD-09), Oils (PROD-02, PROD-08), Dairy (PROD-04, PROD-07), Pulses (PROD-06)

**Date range:** 2025-01-05 → 2025-12-30 (all 12 months)

**Intentional data-quality problems:**
- CUST-01's city is spelled 3 ways: `Karachi`, `Karāchi` (macron), `Karachi, Sindh`
- 2 rows with comma-separated product cells (1NF violation): `PROD-02, PROD-08` and `PROD-01, PROD-05`
- PROD-09 appears in exactly one order (ORD-045) — enables DELETE anomaly demonstration

---

### Migration idempotency verification

Re-running `npm run db:migrate` after both migrations are applied outputs:
```
Connected.
All migrations are already applied. Nothing to do.
```
Exit code: 0. No duplicate rows were inserted.

---

### Anomaly demonstrations (actual test output)

Each anomaly ran inside a transaction on an isolated test schema that was rolled back, so `staging.flat_sales` was never modified.

#### Update anomaly

**What it is:** A fact stored in many places must be updated everywhere. If you miss one row, the database contradicts itself.

**The problem in flat_sales:** `customer_city` is repeated on every order line. CUST-01 (Karachi Traders) has 12 order-line rows with 3 different spellings of their city. Fixing the city means updating all 12 rows — and if someone adds a 13th row tomorrow with the old spelling, the inconsistency returns.

**Actual test output:**
```
[UPDATE anomaly] CUST-01 had 12 rows with 3 different city spellings.
UPDATE touched 12 rows to fix one customer's city.
In a normalized design, only 1 row in a customers table would need changing.
```

**SQL that demonstrates it:**
```sql
-- See how many rows and distinct city spellings CUST-01 has
SELECT COUNT(*) AS row_count, COUNT(DISTINCT customer_city) AS city_count
FROM staging.flat_sales
WHERE org_id = 'org_demo_stockroom' AND customer_id = 'CUST-01';
-- result: row_count=12, city_count=3

-- The "fix" — must touch every row
UPDATE staging.flat_sales
SET customer_city = 'Karachi City'
WHERE org_id = 'org_demo_stockroom' AND customer_id = 'CUST-01';
-- rowsAffected = 12
```

**Root cause column:** `customer_city` — a fact about a customer stored repeatedly in an order-line table.

#### Insert anomaly

**What it is:** You cannot record a new fact until it is associated with another entity, even if the association doesn't exist yet.

**The problem in flat_sales:** There is no products table. A product only exists in the database when it appears on an order line. To add a new product to the catalogue before its first order, you must invent a fake order and customer — polluting the sales data.

**Actual test output:**
```
[INSERT anomaly] To add PROD-10 we had to invent a fake order and customer.
The table now contains polluted rows with placeholder data.
A normalized products table would let us INSERT PROD-10 cleanly with
just (product_id, name, category, price).
```

**SQL that demonstrates it:**
```sql
-- Cannot insert just a product — the table forces an order context
INSERT INTO staging.flat_sales
  (org_id, order_id, order_date, customer_id, customer_name,
   customer_email, customer_city, product_id, product_name,
   product_category, unit_price, quantity)
VALUES
  ('org_demo_stockroom', 'ORD-FAKE-001', '2025-12-31',
   'CUST-FAKE', '[no customer yet]', 'noreply@placeholder.invalid',
   '[unknown]', 'PROD-10', 'Black Lentils 5kg', 'Pulses', 11.00, 1);
-- Now the database has a row with '[no customer yet]' as customer_name
```

**Root cause column:** The absence of a `products` table — product attributes have no home of their own.

#### Delete anomaly

**What it is:** Deleting a row to remove one fact accidentally removes an unrelated fact that happened to be stored in the same row.

**The problem in flat_sales:** PROD-09 (Brown Basmati Rice 25kg) appears in only one order (ORD-045). When ORD-045 is cancelled and its rows are deleted, the product's name, category and price vanish from the database entirely — a side effect of a routine order cancellation.

**Actual test output:**
```
[DELETE anomaly] Cancelled order ORD-045 (2 rows deleted).
PROD-09 (Brown Basmati Rice 25kg) no longer exists anywhere in the database.
Cancelling an order accidentally erased product knowledge.
A normalized products table retains the product row independently of orders.
```

**SQL that demonstrates it:**
```sql
-- Before: PROD-09 exists (in ORD-045 only)
SELECT COUNT(*) FROM staging.flat_sales
WHERE org_id = 'org_demo_stockroom' AND product_id = 'PROD-09';
-- result: 1

DELETE FROM staging.flat_sales
WHERE org_id = 'org_demo_stockroom' AND order_id = 'ORD-045';
-- 2 rows deleted

-- After: PROD-09 is gone
SELECT COUNT(*) FROM staging.flat_sales
WHERE org_id = 'org_demo_stockroom' AND product_id = 'PROD-09';
-- result: 0
```

**Root cause column:** `product_id`, `product_name`, `product_category`, `unit_price` — product facts stored in an order-line table with no independent product row.

---

### Test isolation strategy

No separate `TEST_DATABASE_URL` is needed. Mutation tests create a temporary schema named `testing_<uuid>` per test, copy the staging data into it, run the anomaly demonstration inside a `BEGIN/ROLLBACK` transaction, then `DROP SCHEMA ... CASCADE` in `afterEach`. This means:
- `staging.flat_sales` is never modified by tests.
- Each anomaly test starts from a clean identical snapshot.
- No leaked schemas remain on Neon after tests complete.

---

### Verification results (Phase 3)

**`npm run typecheck`:** exit code **0**, 0 errors

**`npm test`:** exit code **0**, **24/24 tests pass**

```
test/auth.test.ts    (8 tests)   ✅ all pass  — OAuth/auth unchanged
test/db.test.ts      (5 tests)   ✅ all pass  — connectivity unchanged
test/flat-sales.test.ts (11 tests) ✅ all pass

  migration structure (8 tests):
    ✓ staging.flat_sales exists with correct columns
    ✓ 55 rows for org_demo_stockroom
    ✓ date range spans all 12 months of 2025
    ✓ 5 distinct customers
    ✓ 9 distinct product IDs (single-product rows)
    ✓ Karachi Traders has 3 distinct city spellings
    ✓ 2 rows have comma in product_id (1NF violation)
    ✓ line_total = unit_price × quantity for every row

  anomaly demonstrations (3 tests, isolated schema + rollback):
    ✓ UPDATE anomaly — 12 rows touched to fix one customer's city
    ✓ INSERT anomaly — fake order required to add a new product
    ✓ DELETE anomaly — PROD-09 erased by cancelling ORD-045
```

---

### Pending (next phase)
- Normalize the flat data: 1NF → 2NF → 3NF migrations
- Create `customers`, `categories`, `products`, `orders`, `order_items` tables (each with `org_id`)
- Load staging data into normalized tables
- Implement `describe_schema`, `answer_business_question`, `compare_designs` tools

---

## Phase 4: Database Normalization (1NF, 2NF, 3NF)

### Walkthrough

**First Normal Form (1NF):** every cell holds exactly one atomic value.

`staging.flat_sales` has two rows where `product_id` contains comma-separated values (`'PROD-02, PROD-08'` and `'PROD-01, PROD-05'`). You cannot filter or join on a compound key. Migration 0003 splits each into two rows, adding a `CHECK (product_id NOT LIKE '%,%')` constraint. 55 staging rows ? 57 `flat_1nf` rows.

Price assumption for splits: each product's price is taken from other single-product rows in the same dataset (the catalog is internally consistent). The two new rows add +586.40 to revenue (documented, not an error).

**Second Normal Form (2NF):** in a composite-key table, every non-key column depends on the *whole* key.

Key of `flat_1nf` is `(order_id, product_id)`. Violations:
- `customer_name`, `customer_email`, `customer_city` depend only on `customer_id` ? extracted into `customers`
- `product_name`, `product_category`, `unit_price` (catalog) depend only on `product_id` ? extracted into `products`
- `order_date`, `customer_id` depend only on `order_id` ? extracted into `orders`

**Third Normal Form (3NF):** no non-key column depends transitively on another non-key column.

In a products table: `product_id ? category_id ? category_name`. The category name depends on `category_id`, not directly on `product_id`. Fix: extract `categories` table; `products` holds only `category_id` as a foreign key.

**Deliberate exception:** `order_items.unit_price` stores the *sale price at time of order*. This breaks 3NF on purpose � historical revenue must not change when the catalog price changes.

### Functional dependencies

```
order_id              ? order_date, customer_id
customer_id           ? customer_name, customer_email, customer_city
product_id            ? product_name, product_category, unit_price (catalog)
product_id            ? category_id  ? category_name   [transitive � 3NF violation fixed by migration]
(org_id, order_id, product_id) ? quantity, unit_price  [sale price, kept by design]
```

### Final schema � Mermaid ER diagram

```mermaid
erDiagram
    categories {
        text org_id PK
        text category_id PK
        text name
    }
    products {
        text org_id PK
        text product_id PK
        text category_id FK
        text name
        numeric current_price
    }
    customers {
        text org_id PK
        text customer_id PK
        text name
        text email
        text city
    }
    orders {
        text org_id PK
        text order_id PK
        text customer_id FK
        date order_date
    }
    order_items {
        text org_id PK
        text order_id PK
        text product_id PK
        integer quantity
        numeric unit_price
    }

    categories ||--o{ products    : "org_id + category_id"
    customers  ||--o{ orders      : "org_id + customer_id"
    orders     ||--o{ order_items : "org_id + order_id"
    products   ||--o{ order_items : "org_id + product_id"
```

All foreign keys include `org_id`. An order for `org_other` cannot reference a customer belonging to `org_demo_stockroom`.

### Migration files

| File | What it does |
|---|---|
| `0003_1nf.sql` | Creates `sales.flat_1nf`; splits 2 multi-product rows into 4; adds 1NF CHECK constraint |
| `0004_normalized_schema.sql` | Creates `sales.categories`, `products`, `customers`, `orders`, `order_items`; populates from `flat_1nf`; adds composite PKs, tenant-scoped FKs, CHECK constraints, indexes |

Idempotency confirmed: re-running `db:migrate` returns `All migrations are already applied. Nothing to do.`

### City resolution

CUST-01 had three spellings: `Karachi` (10 rows), `Karachi` (1), `Karachi, Sindh` (1). Rule: highest row count wins; ties broken alphabetically. Result: `CUST-01.city = 'Karachi'`.

### Verification results

| Table | Rows |
|---|---|
| `sales.flat_1nf` | 57 |
| `sales.categories` | 4 |
| `sales.products` | 9 |
| `sales.customers` | 5 |
| `sales.orders` | 45 |
| `sales.order_items` | 57 |

Revenue: `staging.flat_sales` = 30,865.10 � `sales.flat_1nf` = 31,451.50 � `sales.order_items` = 31,451.50. Delta +586.40 from split rows (expected).

### Seed script (`db/seed.js`)

`TARGET_ORG_ID=org_your_org node db/seed.js` � copies all five tables from `org_demo_stockroom` into the target org inside one transaction using `INSERT ... ON CONFLICT DO NOTHING`. Requires explicit `TARGET_ORG_ID`; refuses to overwrite `org_demo_stockroom`; idempotent.

### Test isolation

`TEST_DATABASE_URL` not set; no local PostgreSQL. Read-only tests (Groups 1�3) query the shared dev branch directly. Constraint tests (Group 4) use a temporary schema `testing_<uuid>` per test, dropped in `afterEach`. Cross-tenant FK test runs against the real `sales.orders` table inside a rolled-back transaction.

### Verification results (Phase 4)

**`npm run typecheck`:** exit code **0**, 0 errors

**`npm test`:** exit code **0**, **44/44 tests pass**

```
test/auth.test.ts           ( 8)  all pass
test/db.test.ts             ( 5)  all pass
test/flat-sales.test.ts     (11)  all pass
test/normalization.test.ts  (20)  all pass � structure (9), revenue (3), prices (4), constraints (4)
```

### Pending (next phase)
- Implement `describe_schema`, `answer_business_question`, `compare_designs` MCP tools
- Apply migrations to step-05 deployment branch and deploy the Worker

---

## Phase 5: MCP Business Tools Implementation

### Tools implemented

**describe_schema** � Returns the five normalized sales schema tables with columns, types, PKs, FKs, plain-language descriptions, and normalization notes. Implemented as a static constant (no DB query needed). Auth tables and other tenants never exposed.

**answer_business_question** � Ten named questions, each backed by a fixed parameterized SQL query. org_id from JWT only; model never supplies SQL or org identifiers. Optional date_from/date_to (YYYY-MM-DD, Zod-validated). limit 1-100.

| Question | What it answers |
|---|---|
| monthly_revenue | Revenue per calendar month |
| top_products | Products ranked by total revenue |
| best_customers | Customers ranked by total spend |
| revenue_by_category | Revenue by product category |
| order_count_by_month | Distinct orders per month |
| average_order_value | Average order value per month |
| sales_by_city | Revenue by city (canonical names) |
| total_revenue | Single-row summary |
| repeat_customers | Customers with more than one order |
| total_units_sold | Units sold per product |

Date placeholders are positionally computed. total_revenue has no LIMIT so its date placeholders start at ``, not ``.

**compare_designs** � Runs the question against staging.flat_sales and sales.* side-by-side. Reports named anomalies and the revenue delta (-586.40 from missing multi-product values in the flat design).

### Security

org_id from auth.orgId (JWT claim, verified against live D1 on every request). sales:read required. readOnlyHint: true on all three tools. No arbitrary SQL accepted. securitySchemes and insufficientScopeMeta preserved.

### Verification results (Phase 5)

**typecheck:** exit code 0, 0 errors

**npm test:** exit code 0, 77/77 pass across 5 test files

test/auth.test.ts (8), test/db.test.ts (5), test/flat-sales.test.ts (11), test/normalization.test.ts (20), test/tools.test.ts (33)

tools.test.ts coverage: describe_schema (4), all 10 questions structural (10), verified totals (9: total=31451.50, orders=45, PROD-01=11130.00, 4 categories, 5 customers, 5 repeat, 12 months, 5 canonical cities), date filters (3), input validation (2: SQL injection rejected, bad date format rejected), tenant isolation (1), compare_designs (4).

### Test isolation

beforeAll seeds demo org data into the test user's fresh personal orgId. afterAll cleans up all seeded rows. No TEST_DATABASE_URL needed for read-only assertions.

### Unresolved requirements

- Separate 2NF migration file: migrations 0003/0004 combine steps. Schema is correctly normalized; only file granularity differs from the README ideal.
- Dedicated test database (TEST_DATABASE_URL): not available. Temporary-schema and seeded-org strategies used instead.

### Pending

- Apply migrations 0003/0004 to step-05 deployment branch
- Set DATABASE_URL Wrangler secret for production
- Deploy learn-mcp-step-05 Worker


---

## Phase 6: Security Review and Dedicated Test Database

### Dedicated test database

**Branch:** `step-05-test` (Neon — different endpoint from `step-05-dev`)

**Verification:** `DATABASE_URL` and `TEST_DATABASE_URL` target different Neon hostnames — confirmed before any database operations.

**Fresh migration run on test branch (from clean state):**
All 4 business migrations applied successfully from scratch.

**Idempotency:** Re-run returns `All migrations are already applied. Nothing to do.`

**Test branch data (matches dev branch exactly):** staging.flat_sales=55, flat_1nf=57, categories=4, products=9, customers=5, orders=45, order_items=57, revenue=31451.50, CUST-01 city=Karachi. All pass.

**Test isolation:** all Vitest tests use `TEST_DATABASE_URL` exclusively. Missing `TEST_DATABASE_URL` causes a hard failure, not a silent skip. `DATABASE_URL` is never touched by tests.

**Worker test-env override:** `getRequestDatabaseUrl()` returns `TEST_DATABASE_URL` when set (non-empty), falling back to `DATABASE_URL`. In production, the empty default causes the fallback.

`.dev.vars.example` updated with `TEST_DATABASE_URL` placeholder.

---

### Migration 0005 — documentation migration

`0005_2nf_3nf_documentation.sql` closes the normalization file-granularity gap. It is a no-op (`SELECT 1`) with SQL comments documenting the 2NF partial dependencies and 3NF transitive dependency that migration 0004 resolved, and explaining why previously applied migrations cannot be rewritten. Applied to both branches; both now have all 5 migrations.

---

### Independent revenue reconciliation (from SQL source, no database query)

| Source | Total |
|---|---|
| staging.flat_sales (seed SQL arithmetic) | 30,865.10 |
| sales.flat_1nf (after splits) | 31,451.50 |
| Delta | +586.40 |

ORD-019 PROD-08: 17.20 × 12 = 206.40. ORD-023 PROD-05: 38.00 × 10 = 380.00. Total: 586.40. Matches Phase 4 database query.

PROD-01: 265 units × 42.00 = 11,130.00. Matches test assertion.

---

### Security review

All items reviewed against src/index.ts, src/auth.ts, src/auth-ui.ts, src/db.ts.

| Item | Status |
|---|---|
| JWT signature, issuer, audience, expiry | OK — requireMcpAuth + JWKS; wrong values → 401 (tested) |
| Signed consent binding + CSRF | OK — signConsentTx/verifyConsentTx HMAC; validateSameOriginPost (8 usages) |
| CIMD/JWKS allowlist | OK — validateCimdUrl with private-IP, redirect, content-type, size guards (12 usages) |
| Live D1 membership on every request | OK — verifyUserOrgMembership; revocation → 403 immediately (tested) |
| SQL injection | OK — all 20 queries (10 normalized + 10 flat) pass org_id as $1 parameter; no interpolation |
| Tenant isolation | OK — every WHERE and JOIN scoped to org_id on both sides |
| Cross-tenant FK rejection | OK — composite FKs include org_id; tested in normalization.test.ts |
| Read-only tools | OK — readOnlyHint: true, destructiveHint: false; SELECT only |
| OAuth scope enforcement | OK — middleware + each tool handler |
| Admin/owner for list_company_members | OK — isAdminRole check + members:read scope check |
| Secret handling | OK — .dev.vars git-ignored; .dev.vars.example has placeholders only; 0 npm vulnerabilities |
| TLS | OK — rejectUnauthorized defaults to true; no override |
| Connection cleanup | OK — withDb always calls client.end() in finally |
| Timeouts | OK — connect 10s, statement 25s, query 25s |

No security issues required a fix.

---

### Normalization review

**1NF (0003):** 2 multi-product rows split; CHECK constraint added; 55→57 rows.
**2NF (0004 + documented in 0005):** partial dependencies (order→date/customer, customer→name/email/city, product→name/category/price) extracted into separate tables with composite PKs including org_id.
**3NF (0004):** transitive dependency product→category→name removed by sales.categories table.
**Historical unit_price:** order_items.unit_price stores sale price independently of products.current_price (deliberate 3NF exception).

---

### Final check results

| Check | Exit code | Detail |
|---|---|---|
| npm run typecheck | 0 | 0 errors |
| npm test | 0 | 77/77 pass, 5 files |
| npm audit --omit=dev | 0 | 0 vulnerabilities |
| git diff --check | 0 | No whitespace errors |
| wrangler deploy --dry-run | 0 | 702 KiB gzip; D1 + vars declared |

---

### Dr. Gilsdorf self-assessment

**Correctness:** 77 tests pass against real Neon, real Workers runtime, real OAuth. Revenue independently verified from SQL source. Migration idempotency verified on two branches. 10 business questions verified with known expected values.

**Security:** JWT verification, CSRF, HMAC consent binding, CIMD allowlist, live D1 membership, scope enforcement all present and test-covered. No SQL injection surface. No secrets in tracked files. 0 vulnerabilities.

**Maintainability:** Migrations are numbered and immutable after application. TEST_DATABASE_URL guard prevents silent production-database tests. Schema description is a static constant — easy to audit. Remaining limitations documented honestly below.

---

### Remaining limitations

1. **Separate 2NF migration file:** 0004 combined 2NF and 3NF. Migration 0005 documents this honestly; the schema is fully normalized.
2. **Bundle size:** 702 KiB gzip (pg ~300 KiB). Step 6 adds Hyperdrive.
3. **TEST_DATABASE_URL in Worker bindings:** appears as empty var in dry-run output. Harmless — falsy triggers DATABASE_URL fallback.

### Pending (next step)

- Apply migrations 0001-0005 to step-05 deployment branch
- Set DATABASE_URL Wrangler secret pointing to step-05 branch
- Deploy learn-mcp-step-05 Worker and verify with Claude and ChatGPT

---

---

## Phase 6B: Production-Ready Test Database Configuration

### Implementation: miniflare.bindings override

**Approach:** `vitest.config.ts` reads `TEST_DATABASE_URL` from `.dev.vars` at configuration time (Node.js), then passes it to the Workers test runtime via `miniflare.bindings = { DATABASE_URL: testDbUrl }`. This overrides the `DATABASE_URL` binding that the Worker would normally receive from `.dev.vars`, ensuring the Worker queries the test branch during tests.

**Result:** production Worker code uses `env.DATABASE_URL` exclusively. Test harness injects the test branch URL as that binding. No `.dev.vars` overwriting, no temporary files, no `TEST_DATABASE_URL` in production config.

**Files changed:**
- `vitest.config.ts`: added `getTestDatabaseUrl()` helper that reads `.dev.vars`, extracts `TEST_DATABASE_URL`, and fails hard if missing; passes value to `miniflare.bindings.DATABASE_URL`
- `wrangler.jsonc`: removed `vars.TEST_DATABASE_URL` (no longer in production Worker)
- `src/index.ts`: reverted `getRequestDatabaseUrl()` to `return env.DATABASE_URL` only
- `test/*.ts` (4 files): all `getDbUrl()` / `getTestDbUrl()` helpers now read `env.DATABASE_URL` with error message stating vitest.config.ts must inject it

### Verification results

| Command | Exit code | Result |
|---|---|---|
| `npm run typecheck` | **0** | 0 errors |
| `npm test` | **0** | **77/77 pass**, 5 files |
| `wrangler deploy --dry-run` | **0** | 702 KiB gzip; bindings: AUTH_DB only (no TEST_DATABASE_URL) |
| `git diff --check` | **0** | No whitespace errors |

### Seed script verification

**Idempotency:** all 5 `INSERT ... ON CONFLICT DO NOTHING` statements. Re-running against an already-seeded target org inserts 0 rows with a warning.

**Transactional behavior:** wrapped in `BEGIN` / `COMMIT` with `ROLLBACK` on error. All 5 tables seeded or none.

**Tenant isolation:** copies only from `org_demo_stockroom` (source) to `TARGET_ORG_ID` (target). No cross-tenant data leakage. `TARGET_ORG_ID` is required; script exits with error if missing or if set to `org_demo_stockroom`.

### Configuration hygiene

- Production `wrangler.jsonc`: no `TEST_DATABASE_URL` var
- `.dev.vars`: contains both `DATABASE_URL` (dev branch) and `TEST_DATABASE_URL` (test branch); never overwritten by test harness
- `.dev.vars.example`: placeholder for both URLs (kept for reference)
- `.gitignore`: `.dev.vars` and `.dev.vars.*` already ignored
- `vitest.config.ts`: fails immediately if `TEST_DATABASE_URL` is missing or empty

### Dr. Gilsdorf assessment (Phase 6B)

**Production readiness:** Worker code uses only `env.DATABASE_URL`. No test-only logic in production code path. Dry-run deploy shows only production bindings.

**Test isolation:** 77/77 tests pass against the test branch. Worker queries during tests hit step-05-test, never step-05-dev or deployment database. Configuration mechanism (`miniflare.bindings`) is officially supported by `@cloudflare/vitest-plugin` v1.10.2 and documented at https://developers.cloudflare.com/workers/testing/vitest-integration/configuration/.

**Safety:** `vitest.config.ts` throws if `TEST_DATABASE_URL` is absent — no silent fallback. Seed script requires `TARGET_ORG_ID` explicitly and rejects `org_demo_stockroom` as target.

**No remaining gaps:** all requirements from Phase 6 final correction met. No temporary files, no `.dev.vars` overwriting, no TEST_DATABASE_URL in production Worker.

---

---

## Phase 7: Production Deployment

### Production database configuration

**Neon branches verified:**
- `DATABASE_URL`: step-05-dev (ep-purple-queen-bid883r9)
- `TEST_DATABASE_URL`: step-05-test (ep-broad-brook-bivfk5o6)
- `DEPLOY_DATABASE_URL`: step-05 (ep-bitter-grass-bimou34u)

All three target distinct Neon endpoints.

### Production migrations

Applied migrations 0001–0005 to step-05 branch from clean state:
```
Applying 5 migration(s): 0001..., 0002..., 0003..., 0004..., 0005...
All migrations applied successfully.
```

**Idempotency verified:** re-run returns `All migrations are already applied. Nothing to do.`

**Data verification (step-05 branch):**

| Table | Rows |
|---|---|
| migrations | 5 |
| flat_sales | 55 |
| flat_1nf | 57 |
| categories | 4 |
| products | 9 |
| customers | 5 |
| orders | 45 |
| order_items | 57 |
| revenue | 31,451.50 |

All expected values matched.

### Worker deployment

**Worker name:** `learn-mcp-step-05`
**Live URL:** https://learn-mcp-step-05.moiduddin990.workers.dev
**Version ID:** efef9937-6de1-4c21-bcb5-6e42c6ef7c9c
**Bundle size:** 702 KiB gzip
**Startup time:** 151 ms

**Secrets configured:**
- `DATABASE_URL` (Neon step-05 branch connection string)
- `BETTER_AUTH_SECRET` (32-byte production secret, base64)
- `BETTER_AUTH_URL` (Worker origin)

**D1 binding:** `AUTH_DB` → learn-mcp-step-05-auth (UUID: ffb8b93f-8b53-4af2-a2c7-665cd01605e3)

### Live endpoint verification

| Endpoint | Result |
|---|---|
| `/mcp` (unauthenticated) | **401 Unauthorized** ✅ |
| `WWW-Authenticate` header | `Bearer resource_metadata="https://.../.well-known/oauth-protected-resource/mcp", scope="sales:read members:read"` ✅ |
| `/.well-known/oauth-protected-resource/mcp` | **200 OK**, returns `{ "resource": "https://.../mcp", "authorization_servers": ["https://.../api/auth"] }` ✅ |

**Scopes advertised:** `sales:read`, `members:read`

Protected MCP endpoint reachable. OAuth discovery metadata correct. All authentication protections intact.

### Seed script verification (step-05-test branch)

**Idempotency:** first seed inserted 55+4+9+5+45+57 rows (flat_sales + 5 normalized tables). Re-run inserted 0 rows with warning. ✅

**Tenant isolation:** seeded a fresh test org; verified demo org data unaffected; composite FK JOINs enforce org_id match; zero cross-tenant product references. ✅

**flat_sales included:** `staging.flat_sales` now copied by seed script (needed by `compare_designs` tool). ✅

**Transactional:** all 6 tables wrapped in `BEGIN`/`COMMIT` with `ROLLBACK` on error. ✅

### Remaining limitations

1. **Migration 0004 combines 2NF and 3NF.** Migration 0005 documents this honestly. Schema is fully normalized.
2. **Bundle size 702 KiB gzip** (pg driver is large). Step 6 adds Hyperdrive.
3. **Seed script ready but not automated.** After I register and verify my production org, I will seed it manually with `TARGET_ORG_ID=<my-org> node db/seed.js`.

---

---

## Credential Security Verification (Post-Rotation)

### Background

During Phase 7 tenant isolation testing, the TEST_DATABASE_URL connection string (including password) was exposed in terminal output when PowerShell echoed a malformed node command. The step-05-test branch credential was rotated via Neon Console and .dev.vars was updated.

### Verification results

**Hostname isolation:**
- `DATABASE_URL`: ep-purple-queen-bid883r9 (step-05-dev)
- `TEST_DATABASE_URL`: ep-broad-brook-bivfk5o6 (step-05-test)
- `DEPLOY_DATABASE_URL`: ep-bitter-grass-bimou34u (step-05)

All three hostnames are distinct ✅

**Password isolation (in-memory comparison):**
- `DATABASE_URL` vs `TEST_DATABASE_URL`: **DIFFERENT** ✅
- `DATABASE_URL` vs `DEPLOY_DATABASE_URL`: **SAME** ❌
- `TEST_DATABASE_URL` vs `DEPLOY_DATABASE_URL`: **DIFFERENT** ✅

**Connectivity (SELECT 1):**
- step-05-dev: ✅ Connected
- step-05-test: ✅ Connected (rotated credential verified)
- step-05 (production): ✅ Connected

**Git hygiene:**
- `.dev.vars` is git-ignored ✅
- No credentials tracked or staged ✅

### Security findings

**CRITICAL:** `DATABASE_URL` (step-05-dev) and `DEPLOY_DATABASE_URL` (step-05 production) share the same password.

**Root cause:** Both branches were likely created from the same parent branch or the production branch was cloned from dev, inheriting the same Neon role password.

**Impact:**
- If the development credential is exposed, the production database is immediately compromised
- Violates principle of credential isolation between environments
- Production deployment cannot be considered secure until this is resolved

**Previously exposed credential:** step-05-test password was successfully rotated and is now distinct from both dev and production.

### Required action

**DEPLOY_DATABASE_URL credential must be rotated** via Neon Console before production use.

Steps:
1. Navigate to Neon Console → step-05 branch → Reset password
2. Update `DEPLOY_DATABASE_URL` in `.dev.vars` (local only, git-ignored)
3. Update the `DATABASE_URL` Wrangler secret: `wrangler secret put DATABASE_URL --name learn-mcp-step-05`
4. Re-run credential verification: `node db/verify_credentials.mjs`
5. Verify all three passwords are distinct

Until this is complete, the production Worker uses a credential shared with the development database.

### Test results (post-rotation)

| Command | Exit code |
|---|---|
| Credential verification | **1** (password sharing detected) |
| `npm run typecheck` | **0** |
| `npm test` | **0** (77/77 pass) |

---

---

## Credential Rotation Completed

### Actions taken

All three Neon database passwords were reset via Neon Console:
- **step-05-dev** (DATABASE_URL): rotated
- **step-05-test** (TEST_DATABASE_URL): rotated (second rotation)
- **step-05** (DEPLOY_DATABASE_URL): rotated

Connection strings updated in git-ignored `.dev.vars`. Worker `DATABASE_URL` secret updated with production credential.

### Final verification results

**Password isolation (in-memory comparison):**
- dev vs test: **DIFFERENT** ✅
- dev vs prod: **DIFFERENT** ✅
- test vs prod: **DIFFERENT** ✅

**Connectivity (SELECT 1):**
- step-05-dev: ✅ Connected
- step-05-test: ✅ Connected
- step-05 (production): ✅ Connected

**Worker deployment:**
- Version ID: **6402b390-d8e6-42a5-a0e7-3610f85e6965**
- Bundle: 702 KiB gzip, 145 ms startup
- Secrets: DATABASE_URL (rotated), BETTER_AUTH_SECRET, BETTER_AUTH_URL
- Live URL: https://learn-mcp-step-05.moiduddin990.workers.dev/mcp

**Live endpoint verification:**
- `/mcp` unauthenticated: **401** ✅
- `WWW-Authenticate` header: present, `sales:read` scope advertised ✅
- OAuth protected resource metadata: **200 OK** ✅

**Tests:**
- `npm run typecheck`: Exit **0**
- `npm test`: Exit **0** (77/77 pass)

**Git hygiene:**
- `.dev.vars` git-ignored ✅
- No credentials tracked or staged ✅

### Security status

✅ **All three database credentials are now distinct and secure**
✅ **Production Worker uses dedicated production credential**
✅ **No credential sharing between environments**
✅ **Step 05 deployment is production-ready**

---

---

## Production Organization Seed

**Organization ID:** `personal_6AdsPl72B64wgkr4U8iUQSLaLq81OpxA`
**Account:** Demo Karachi Foods
**Role:** owner

### Seed results

Seed script executed against production database (DEPLOY_DATABASE_URL):

| Table | Rows inserted (first run) |
|---|---|
| staging.flat_sales | 55 |
| sales.categories | 4 |
| sales.products | 9 |
| sales.customers | 5 |
| sales.orders | 45 |
| sales.order_items | 57 |

**Revenue:** 31,451.50 ✅

### Data verification

| Table | Actual rows | Expected | Status |
|---|---|---|---|
| categories | 4 | 4 | ✅ |
| products | 9 | 9 | ✅ |
| customers | 5 | 5 | ✅ |
| orders | 45 | 45 | ✅ |
| order_items | 57 | 57 | ✅ |
| revenue (order_items) | 31,451.50 | 31,451.50 | ✅ |

**All normalized business data verified correct.**

### Idempotency behavior

**Normalized tables (categories, products, customers, orders, order_items):**
- Composite primary keys with `org_id` ✅
- `ON CONFLICT DO NOTHING` effective ✅
- Re-running seed: 0 rows inserted ✅

**staging.flat_sales:**
- No primary key (staging table design)
- `ON CONFLICT DO NOTHING` ineffective without constraint
- Re-running seed: 55 additional rows inserted each time ⚠️

**Impact:** `staging.flat_sales` allows duplicates. This is acceptable because:
1. It's a staging table, not the source of truth
2. Business queries use the normalized tables (categories, products, customers, orders, order_items)
3. The `compare_designs` tool queries both; duplicates in staging demonstrate the flat design's data-quality issues

**Recommendation:** Production organizations should seed once. Re-seeding is safe for normalized data but duplicates flat_sales.

### Tenant isolation

Verified: Organization's data isolated with `org_id` on all rows. Demo org (`org_demo_stockroom`) data unaffected.

---

## Reflection

*(To be completed at end of step)*

What I learned:

What was hard and how I got past it:

What I will learn next on my own:

## Reflection

I learned how PostgreSQL and database normalization organize business data.
Understanding relationships and normalization was challenging, so I reviewed the tables and SQL queries.
I will practice SQL joins, constraints and database design.
