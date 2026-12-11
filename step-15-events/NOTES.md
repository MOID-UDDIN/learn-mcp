[Live MCP endpoint](https://learn-mcp-step-15.moiduddin999.workers.dev/mcp)

## Live evidence

Both clients retrieved `order.created` and `sales.threshold_reached` with `list_recent_events` on December 9, 2026. A read-only check of the two demo tenants in Neon matched all four event IDs, payloads, and timestamps to the screenshots. All four rows had a dispatch checkpoint.

| Client | Order ID | December 2026 revenue / threshold | Event IDs in order |
| --- | --- | --- | --- |
| [Claude](claude.png) | `ORD-1796830008782-026e` | $420.00 / $400.00 | `54118a95-3fd8-474a-86eb-523ddc23d1ea`, `2d61e16d-ee9c-4344-b84a-5f27052d3d58` |
| [ChatGPT](chatgpt.png) | `ORD-1796829607107-dcdb` | $42.00 / $40.00 | `659d0cf1-2558-4a36-b35d-4a2c7f06569e`, `7f743257-022a-4e94-be35-23b07a8ed3bc` |

The MCP matrix lists no Events support for Claude web or Desktop and lists webhook-only support for ChatGPT. Both screenshots demonstrate fallback retrieval. Native poll, push, webhook receipt, and failed-send recovery lack end-to-end evidence. [MCP client support matrix](https://modelcontextprotocol.io/extensions/client-matrix)

## Implementation and verification

- Step 15 deployed with isolated D1, KV, import and event queues, a report Workflow, and shared and enterprise Hyperdrive configurations with caching disabled. The Step 15 Neon production, development, and test branches each received the outbox and dispatch migrations in both databases. D1 auth migrations completed locally and remotely.
- The order transaction writes minimal event payloads to a forced-RLS outbox. A tenant transaction lock serializes order creation. A unique company, event name, and month key records one threshold crossing per company and month. The queue consumer checkpoints dispatch after updating the company Durable Object. The object stores webhook subscriptions and the last threshold event by month. The webhook sender rechecks the subscriber's membership, validates the destination for each send, and signs each delivery.
- The recorded Workers integration run passed 93 tests across 10 files, including a second tenant's empty fallback feed, threshold deduplication, and no new event after a rejected order. The run preceded the final push and webhook changes. The client screenshots each cover one tenant. The existing Neon records confirm distinct events for both tenants. Live cross-tenant subscriptions, duplicate queue delivery, and removed-member delivery rejection remain unverified. Typecheck and widget build passed on the deployed code. MCP Inspector has no recorded pass.
- The two demo tenant identifiers are masked in the screenshots. Both exposed demo passwords were rotated on December 9, 2026, and the replacements are in the git-ignored `.env.test-accounts` file. The Claude demo passed live sign-in, old-password rejection, and session revocation checks. The ChatGPT demo password matched the updated live Better Auth hash, while the sign-in endpoint repeatedly returned HTTP 503. A scoped D1 check showed zero sessions and zero unrevoked stored OAuth grants for the two demo accounts after revocation. Previously issued self-contained access tokens may remain valid until expiry.

## Defence

[Project defence video](https://youtu.be/Un4nOwpFugM?si=rNgZlz-l5RAe2GB7)

1. Walk through the test order from `create_order` to `list_recent_events` and point out the matching amount and stable event IDs.
2. Explain where the OAuth tenant, Postgres row policy, and webhook membership check each apply. Show what an uncommitted or rejected order does to the outbox.
3. Explain how a threshold event can lead to `generate_sales_report` in a Tasks-capable client, or `start_sales_report` followed by `get_report_status` and its widget. Use the event month to choose the report year and show the approval gate.

## Reflection

- What I learned: _Learner to complete._
- What was hard and how I got past it: _Learner to complete._
- What I will learn next on my own: _Learner to complete._

## Reflection

I learned how transactional outboxes, queues and event handlers deliver business notifications.
Understanding event delivery and duplicate prevention was challenging, so I reviewed order and sales-threshold events.
I will explore event-driven architecture and reliable event processing.
