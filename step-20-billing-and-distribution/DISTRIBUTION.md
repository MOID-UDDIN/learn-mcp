# Stockroom Step 20 — Directory Distribution & Submission Package

This document prepares **Stockroom Step 20** (`https://learn-mcp-step-20.moiduddin32.workers.dev/mcp`) for submission to **Claude's Connectors Directory** and **ChatGPT's Plugin Directory** (custom MCP server / plugin listing).

---

## 1. Public Listing vs. Custom Connector Decision

- **Public directory listing** (Claude Connectors Directory / ChatGPT Plugin Directory): Use for Stockroom's multi-tenant SaaS offering, where small distributors and retailers sign in via OAuth 2.1 (Better Auth + organization plugin) and each company's data is isolated by `org_id` + PostgreSQL `FORCE ROW LEVEL SECURITY`.
- **Custom connector** (private URL): Use for a single enterprise client with a dedicated Neon database (`HYPERDRIVE_ENTERPRISE`) or private internal policies that should not appear in public directories.

---

## 2. ChatGPT Directory Compliance Setting (`CHATGPT_LISTING_MODE`)

Per **OpenAI Plugin Guidelines, Section 5.1 (Commerce and Monetization)**, a listed ChatGPT plugin may not show pricing plans, promote upgrades, or link to an external checkout inside ChatGPT.

- **Configuration:** Set `CHATGPT_LISTING_MODE=true` in `cloudflare.config.ts` / environment bindings when deploying a ChatGPT directory build (default is `false` for Claude and general custom-connector use).
- **Behavior when `CHATGPT_LISTING_MODE=true`:**
  - Server-side monthly limits and `CompanyBilling` Durable Object metering remain **100% enforced**.
  - `get_my_plan` and quota-exceeded messages omit `upgrade_url` and do not promote paid plans or link to Stripe Checkout.
  - `upgrade_plan` explains that plan management happens outside ChatGPT without returning a checkout URL.
  - The `my-plan` widget hides the **Upgrade on Stripe** button (`listing_mode: "chatgpt_directory"`).

---

## 3. Claude Connectors Directory Pre-Flight Checklist

| Area | Requirement | Status in Stockroom Step 20 |
| --- | --- | --- |
| **Auth** | OAuth 2.1 (DCR or CIMD) — no static bearer tokens | **Ready:** Better Auth OAuth 2.1 + `@better-auth/cimd` + `@better-auth/mcp`, protected-resource metadata at `/.well-known/oauth-protected-resource/mcp` |
| **Tool annotations** | Every tool sets `annotations.title` + `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint` | **Ready:** All tools including `get_my_plan` (`readOnlyHint: true`) and `upgrade_plan` (`openWorldHint: true`) set explicit annotations |
| **Tool names** | <= 64 characters, `snake_case` | **Ready:** All 32 tools use `snake_case` under 30 chars |
| **Widget layout** | Inline height <= 500px, no nested scroll containers, >= 44pt touch targets, WCAG-AA contrast | **Ready:** `my-plan` (`maxHeight: 460`, `minHeight: 44` button) + Step 19 widgets |
| **Theming** | Transparent background, `color-scheme: light dark`, `applyHostStyleVariables` | **Ready:** Shared `theme.css` + `useMcpApp.ts` |
| **External links** | Use `app.openLink` and declare allowed link URIs (`https://checkout.stripe.com`) | **Ready:** `my-plan` uses `app.current?.openLink({ url })`; `https://checkout.stripe.com` declared in Allowed Link URIs |
| **Screenshots** | 3–5 PNGs, >= 1000px wide, cropped to app response only | **Captured:** `claude.png`, `claude-limit.png`, `chatgpt.png`, `stripe-checkout.png`, `stripe-success.png` (cropped to app/checkout responses; verify >= 1000px width if submitting publicly) |
| **Privacy Policy & Terms** | Publicly linked, accurate data handling | **Ready (draft below)** |
| **Reviewer Test Account** | Dedicated non-production test account + org | **Ready (plan below)** |

---

## 4. OpenAI Plugin Directory Checklist

- [x] Streamable HTTP `/mcp` endpoint with OAuth 2.1 authentication
- [x] Tool descriptions and Zod schemas clear, accurate, and free of prompt injection
- [x] Read-only vs. write/side-effect annotations accurately declared
- [x] `CHATGPT_LISTING_MODE=true` removes all pricing/upgrade/checkout links for ChatGPT directory compliance (Section 5.1, verified via automated e2e test)
- [x] Live `chatgpt.png` screenshot captured against deployed `/mcp` URL (custom connector flow, Free-tier exhaustion, Stripe Sandbox Checkout, and `Pro Plan` upgrade verified)

---

## 5. Privacy Policy (Draft)

**Effective Date:** December 15, 2026  
**Service:** Stockroom Sales Assistant (MCP Server)  
**Operator:** Stockroom (Bootcamp Demo / Moid Uddin)

1. **Data We Collect:**
   - **Account & Organization Data:** Name, email address, organization membership, and role stored in Cloudflare D1 (`AUTH_DB`) for OAuth 2.1 authentication.
   - **Business Data:** Customers, products, orders, sales reports, and policy documents scoped to your organization (`org_id`) in Neon PostgreSQL with forced row-level security.
   - **Usage & Billing Metadata:** Monthly tool-call, report, and import counts per organization in Cloudflare Durable Objects (`CompanyBilling`), plus Stripe customer/subscription IDs and Checkout session IDs. **We never collect, store, or process credit card numbers; all payment details are handled exclusively by Stripe.**
2. **How We Use Data:** Solely to authenticate users, enforce organization-level access and plan quotas, and execute requested sales analytics, reporting, and order workflows.
3. **Tenant Isolation & Security:** Every database query runs inside a transaction-scoped PostgreSQL role (`stockroom_connector` with `NOBYPASSRLS`) with `FORCE ROW LEVEL SECURITY`. One company's data or usage never crosses into another company.
4. **Data Retention & Deletion:** Organization data and usage records are retained while the account is active and deleted upon written request to the operator.

---

## 6. Terms of Service (Draft)

1. **Service Scope:** Stockroom provides an AI-native sales back-office MCP server for authorized company members.
2. **Plans & Limits:** Free (\$0/mo: 100 tool calls, 2 reports, 2 imports), Pro (\$29/mo: 2,500 tool calls, 50 reports, 25 imports), and Team (\$99/mo: 15,000 tool calls, 300 reports, 150 imports) reset on the 1st of each UTC month.
3. **Billing & Cancellations:** Paid subscriptions are billed monthly via Stripe Checkout. Only company owners or admins may initiate upgrades. Canceling a subscription reverts the company to Free limits and halts in-flight queued jobs at their next runtime check.
4. **Acceptable Use:** Automated abuse, cross-tenant probing, or exceeding rate/quota limits is prohibited.

---

## 7. Reviewer Test Account Plan

For Anthropic and OpenAI directory reviewers (using **synthetic test data only** — no real customer data or live cards):

1. **Reviewer Organization:** `Stockroom Reviewer Demo Org` (`tier: shared`, pre-seeded with synthetic customers, products, orders, and policy documents).
2. **Credentials:** Dedicated reviewer email + password stored in the directory submission portal's private reviewer-notes field (never committed to git).
3. **Test Flow:**
   - Sign in via OAuth 2.1 consent screen and select `Stockroom Reviewer Demo Org`.
   - Run `get_my_plan` to inspect the plan and usage widget.
   - Run `get_sales_dashboard` and `list_orders` to verify sales tools and widgets.
   - Trigger a quota limit on a secondary test org or run `upgrade_plan` (in Stripe test mode, using test card `4242 4242 4242 4242`).

---

## 8. Remaining Items Before Actual Directory Submission

1. **Completed for Bootcamp:** `learn-mcp-step-20` deployed to `https://learn-mcp-step-20.moiduddin32.workers.dev/mcp` with `BETTER_AUTH_SECRET`, `CONFIRMATION_SECRET`, `STRIPE_SECRET_KEY`, and `STRIPE_WEBHOOK_SECRET` configured; **146/146** automated tests passed; live Claude and ChatGPT flows + screenshots (`claude.png`, `claude-limit.png`, `chatgpt.png`, `stripe-checkout.png`, `stripe-success.png`) verified.
2. **Pending for Public Directory Submission:** Host the Privacy Policy and Terms of Service at public HTTPS URLs (e.g., `/privacy` and `/terms` or a static page).
3. **Pending for Public Directory Submission:** Replace the temporary 7-day Stripe Sandbox (`acct_1UmuYTL9sOUhEwcY`, expires December 22, 2026) with a permanent Stripe account where supported.
4. **Pending for Public Directory Submission:** Provision the dedicated reviewer test account credentials in the directory submission portal (never committed to git) and submit for review.
