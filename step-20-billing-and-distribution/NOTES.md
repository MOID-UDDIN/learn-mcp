https://learn-mcp-step-20.moiduddin32.workers.dev/mcp

# Step 20: Billing and Distribution — Notes & Verification Evidence

## 1. Deployment & Isolated Resources

- **Worker:** `learn-mcp-step-20` (`https://learn-mcp-step-20.moiduddin32.workers.dev/mcp`)
- **Cloudflare Profile / Account:** `moiduddin32` (`f624c04646794b2778349a2e0c13f730`, Free plan)
  - D1 (`AUTH_DB`): `4405f97f-b351-421c-873b-2061a5d890a2` (`0001_better_auth.sql`, `0002_rate_limit_and_personal_org.sql`)
  - KV (`SETTINGS_KV`): `be21ae3f3867427c8f05f86c797dfb08`
  - Hyperdrive (`HYPERDRIVE`): `ef1cd8e886c54c189ece0ea98c1e1b10` (Neon `main`, `stockroom_connector`)
  - Hyperdrive (`HYPERDRIVE_ENTERPRISE`): `ec5af16bc9bb40358178166a0e6e1f82` (Neon `enterprise`, `stockroom_connector`)
  - Queues: `learn-mcp-step-20-order-imports` (`2c1aedbad9814a67b9409588d7679d45`), `-dlq` (`a6eeba6159104956bff323f77879338f`), `learn-mcp-step-20-events` (`e333c131964749018741164973bcbe06`), `-dlq` (`2bade9954238491a836470af516a4cec`)
  - Durable Objects & Workflow: `UserState`, `CompanyEvents`, `CompanyBilling`, `PasswordKdf`, `learn-mcp-step-20-generate-sales-report`
- **Neon Project (`moiduddin990`):** `learn-mcp-step-20` (`snowy-paper-29963688`, `aws-ap-southeast-1`) with `main` (`br-blue-mode-bitf5j9a`) and `enterprise` (`br-steep-glitter-bive9fh7`), migrations `0001`–`0019` applied, `stockroom_connector` (`rolbypassrls = false`), `FORCE ROW LEVEL SECURITY` verified.
- **Plans:** Free (`$0/mo`: 100 tool calls, 2 reports, 2 imports, 50 rows/import), Pro (`$29/mo`: 2,500 tool calls, 50 reports, 25 imports, 1,000 rows/import), Team (`$99/mo`: 15,000 tool calls, 300 reports, 150 imports, 5,000 rows/import).

---

## 2. Automated Verification (`146/146` Passed)

- `npm run typecheck` (`cf workers types --mode dev && tsc`): Passed
- `node scripts/check-query-org-filters.mjs`: Passed (`12/12` tables)
- `npm run build:widgets`: Passed (`7/7` widgets including `my-plan.html`)
- `npm run test:unit`: **11/11 passed** (3 files, including `rkcs_test_` / `rk_test_` / `sk_test_` validation and `CHATGPT_LISTING_MODE` checks)
- `npm test` (isolated Step 20 Docker Postgres on `127.0.0.1:55421` & `55422`): **135/135 passed** across 12 files (`117` main batch, `3` `tasks.test.ts`, `6` `security.test.ts`, `9` `billing.test.ts`), covering non-admin refusal, cross-tenant webhook spoofing, duplicate & same-timestamp Stripe events, out-of-order rejection, 20-call DO concurrency, signed webhooks, queued-work cancellation, costly-action confirmation without double-charging, and `CHATGPT_LISTING_MODE=true`.

---

## 3. Live Claude & ChatGPT Verification Evidence

- **Claude (`claude-limit.png`, `claude.png`):**
  - `claude-limit.png`: Free plan reached `2/2 (100%)` monthly sales reports (`4/100` tool calls); 3rd `start_sales_report` (2024) was blocked with `"Plan limit reached. Your company has used its monthly report limit (2/2) for December 2026 on the Free plan."` while `get_my_plan` remained accessible.
  - `claude.png`: After completing Stripe Sandbox Checkout (`stripe-checkout.png`, `stripe-success.png`), `get_my_plan` rendered the native `Pro Plan` (`$29/mo`, `active`) widget with updated limits (`4/2500` tool calls, `2/50` reports, `0/25` imports).
- **ChatGPT (`chatgpt.png`):**
  - Connected custom connector `Stockroom Step 20` on an isolated company (`Free Plan`, `0/100` tool calls, `0/2` reports).
  - Exercised `start_sales_report` (2026) with mandatory confirmation (`REPORT`) — including a **confirmation retry** where an initial stale/reused confirmation attempt was safely refused without consuming quota, followed by a fresh `REPORT` confirmation that succeeded (`1/2` reports).
  - Executed `start_sales_report` (2025 -> `2/2` reports), verified `start_sales_report` (2024) was blocked at `2/2`, completed `upgrade_plan` via Stripe Sandbox Checkout, and verified `get_my_plan` updated to `Pro Plan` (`$29/mo`, `active`, `4/2500` tool calls, `2/50` reports, `0/25` imports).

---

## 4. Stripe Accountless Sandbox Expiry & Renewal Procedure

- **Stripe Sandbox:** Account `acct_1UmuYTL9sOUhEwcY` (created via `stripe sandbox create --email moiduddin990@gmail.com --non-interactive` because Pakistan is unavailable in standard Stripe account registration).
- **Expiry Date:** **December 22, 2026** (`2026-12-22`).
- **Secure Renewal Procedure (for future grading if expired):**
  1. Run `stripe sandbox create --email moiduddin990@gmail.com --non-interactive -p step20-grade-<YYYYMMDD>`.
  2. Recreate `$29/mo` (`Stockroom Pro`) and `$99/mo` (`Stockroom Team`) recurring prices and the `/webhooks/stripe` endpoint pointing to `https://learn-mcp-step-20.moiduddin32.workers.dev/webhooks/stripe`.
  3. Update `STRIPE_PRICE_PRO`, `STRIPE_PRICE_TEAM`, `STRIPE_SECRET_KEY` (`rkcs_test_...`), and `STRIPE_WEBHOOK_SECRET` (`whsec_...`) on `learn-mcp-step-20`, then run `npx cf deploy --mode production`.
  4. Completing a new Checkout session automatically reconciles `stripe_customer_id` / `stripe_subscription_id` in `sales.company_subscriptions` via `processStripeWebhookEvent`.

---

## 5. Reflection

I learned how Stripe billing, webhooks and company-specific usage limits work in an MCP application.
The hardest part was setting up Stripe from Pakistan and resolving local database testing issues, which I overcame using Stripe's official temporary sandbox and Docker.
Next, I will learn how to build a complete MCP application for a real client.
