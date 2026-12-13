# Step 18 cross-client test plan

Status: representative staging pass reviewed on 13 December 2026. Full staging coverage and production verification remain pending. Once production is approved, repeat the plan against the production connector in the required hosts. Start each session with a fresh OAuth connection and a different run marker. Use disposable demo companies A and B on shared storage and C on enterprise storage. Seed distinct orders, customers, products, and policy passages. Have a demo admin, member, and removable member. Use provider-controlled demo email addresses for invitations.

For each row, record the host, build version, date, tool and arguments actually observed, outcome, widget or fallback, and sanitized request ID. Mark pass, fail, or unsupported by host with fallback verified. A model's prose alone is insufficient. Repeat each widget follow-up through its controls where supported. Plain-text results should convey the same business outcome and usable IDs. Review and explicitly approve only demo writes.

Use [Step 18 staging](https://learn-mcp-step-18-staging.moiduddin555.workers.dev/mcp) for the pre-release pass. Run the same 28 tool cases in each host with dedicated synthetic staging identities. Group read-only prompts in one conversation per host and run the confirmation, role and tenant checks in separate sessions. Capture the tool trace and rendered result for each of the four widgets.

The disposable browser fixture is stored locally in this step’s ignored `.env.test-accounts` file. Its Windows ACL grants access only to the current user. Keep credential entry and OAuth approvals outside the recordings.

| Widget | Tool | Evidence to record |
| --- | --- | --- |
| Orders table | `list_orders` | Second page through the widget and next cursor in the text result |
| Sales chart | `get_sales_summary` | Month and product views, table toggle and matching text totals |
| Order form | `show_order_form` | Draft fields, confirmed demo submission and text instructions |
| Task status | `get_report_status` | State change and matching text summary with the same run ID |

### Reviewed staging evidence

The [Claude web screenshot](claude.png) and [ChatGPT screenshot](chatgpt.png) match the original PNGs by SHA-256. Cloudflare staging audit records independently showed `completed` outcomes for the ten distinct tools below in each web client, all under the seeded Stockroom Demo Distributors company. The captures show authenticated read behavior for the `member` role. Claude Desktop was not part of this manual evidence set.

| Check | Claude web | ChatGPT |
| --- | --- | --- |
| `list_orders` | **PASS**. The widget and text show `ORD-S18-STAGING-A` for `CUST-S18-STAGING-A`, one item, $10.00 | **PASS**. Same order, customer and total in the widget and text |
| `get_sales_summary` | **PASS**. Month and product charts rendered, with $26,089.75 across the displayed ten months and $31,461.50 across ten products | **PASS**. Same aggregates and native charts, with text tables |
| `show_order_form` | **PASS** for rendering. Customer, date, product, quantity and review controls are visible | **PASS** for rendering. The form and controls are visible |
| `describe_schema` | **PASS**. The text lists five sales tables and their relationships | **PASS**. Five tables and relationships are shown |
| `compare_designs` | **PASS** for tool execution and the two reported totals. **FAIL** for the text comparison, which gives $586.40 as the difference between totals of $30,865.10 and $31,461.50. The arithmetic difference is $596.40 | **PASS**. Same totals and the correct $596.40 difference |
| `list_my_companies`, `get_company_settings` | **PASS** for membership and settings reads. Active role was `member` | **PASS** for membership and settings reads. Active role was `member` |
| `list_recent_events`, `view_draft` | **PASS** for the empty states. No recorded events or active draft | **PASS** for the same empty states |
| `search_sales_policy` | **PASS** for execution and a safe no-match response. **UNVERIFIED** for a positive source citation | **PASS** for execution and a safe no-match response. **UNVERIFIED** for a positive source citation |

**Revenue correction verified separately.** A read-only PostgreSQL transaction used the restricted staging connector and the seeded shared tenant's transaction-local RLS context. It returned $30,865.10 across 45 flat orders and $31,461.50 across 46 normalized orders. The $596.40 difference consists of $206.40 from `ORD-019`, $380.00 from `ORD-023`, and $10.00 from the normalized-only `ORD-S18-STAGING-A` fixture. The $586.40 figure in Claude's original screenshot accounts for the first two orders. The original screenshot and **FAIL** for its explanation are preserved.

The original manual captures covered the representative cases above. The subsequent checks below supply separate evidence for widget controls, the Task Status widget, tenant isolation and protocol text fallbacks. Confirmed browser order submission and any client cases outside the captured results remain unverified. [Verified staging CI](https://github.com/MOID-UDDIN/learn-mcp/actions/runs/49128502521)

### Additional live staging checks

Ran all 18 remaining cases through the deployed staging MCP protocol using a disposable personal company for writes and a seeded company token for reads and negative controls. These outcomes verify the server contract. The prior screenshots remain the evidence for actual widget rendering in Claude and ChatGPT.

| Check | Live staging result |
| --- | --- |
| `list_company_members`, `update_company_settings`, `update_company_playbook` | **PASS**. The fixture owner listed both roles and updated its own settings and playbook. The seeded member received HTTP 403 on member listing and settings changes |
| `create_order`, `add_to_draft`, `clear_draft`, `submit_draft` | **PASS**. Declining created no order. Confirming created a $7.50 synthetic order. The draft was tenant-scoped, cleared after confirmation, and submitted under its expected order ID |
| `answer_business_question`, `find_products`, `add_policy_document` | **PASS**. Read revenue and ranked products and verified a citation for a synthetic policy passage |
| `bulk_import_orders`, `get_import_status` | **PASS**. One synthetic row completed, with zero failures. The other tenant could not read the import |
| `generate_sales_report`, `start_sales_report`, `get_report_status`, `approve_report` | **PASS**. Verified the native Tasks handle through completion, the non-Tasks fallback, the plain-text run ID, published result, and admin-only approval |
| `remove_member` | **PASS**. Removed only the temporary membership in the disposable company and verified the seeded member binding stayed intact |
| `invite_member` | **PASS on staging version `324a5ec2-0bf9-4815-8df7-d122b3b619a4`**. One confirmed pending invitation matched its D1 row, which had a creation timestamp and a seven-day expiry. The prior deployed version failed because it omitted `invitation.createdAt` |

**PASS** for server-side widget support. The Task Status app resource loaded from staging and its report changed from awaiting approval to published. A client without Tasks received the start-and-status alternative. Text-only order pagination returned a different order on page two, and the first page's text contained the same order ID as its structured result. The customer-grouped chart response returned two rows totaling $17,267.90, and its text matched the structured total. The authenticated ChatGPT connector returned zero orders for fixtures B and C. The reciprocal direct staging reads also returned zero rows.

**PASS** for standalone order-form text on staging version `324a5ec2-0bf9-4815-8df7-d122b3b619a4`. An authenticated call confirmed the text supplied ordering and confirmation instructions, listed six customer IDs and ten product IDs, and contained no B or C fixture IDs. The earlier deployed version returned only catalog counts in text.

### Follow-up in the authenticated Chrome profile

| Check | Claude web | ChatGPT |
| --- | --- | --- |
| Orders pagination | **PASS**. After learner approval, the native widget showed `ORD-001` and `ORD-002`. Clicking **Next page** showed page 2 starting at `ORD-003`, with 25 rows | **PASS**. Clicking **Next page** replaced `ORD-001` and `ORD-002` with page 2 beginning at `ORD-003`. The widget used its default limit of 25 for the callback |
| Chart grouping and table control | **PASS**. The native Month chart showed $26,089.75. **Product** switched to $31,461.50 across ten products. **Table view** showed the product names and revenue, including $11,130.00 in the first row | **PASS**. **Product** showed $31,461.50 across ten products. **Table view** displayed Product and Revenue columns and the same $11,130.00 first row |
| Task Status widget | **PASS**. After learner approval, the native Sales report widget for the existing run showed **Wait for manager approval**, and the response text showed `awaiting_approval`. The report was left unpublished | **PASS**. The native Sales report widget showed **Wait for manager approval**. The accompanying text showed `awaiting_approval`. The synthetic report stayed unpublished |
| Order form controls | **PASS** for selecting one synthetic $10.00 item and clicking **Review Order**. The widget displayed its `CREATE` field and **Confirm Order** button. The learner confirmation and receipt are **UNVERIFIED** | **PASS** for adding and removing a line. The estimate changed from $45.00 to $90.00 and back. The earlier staging version **FAILED** at review because ChatGPT wrapped the two-call challenge in a host error. The fix is deployed. ChatGPT review and a confirmed receipt remain **UNVERIFIED** on the fixed version |
| Browser tenant isolation | **PASS** for the tenant A identity. Three customer-filtered `list_orders` calls showed one $10.00 order for A and zero rows for B and C. The separate CI confirms that B and C have their own rows | Previously **PASS** for the B and C negative reads with the connected staging fixture |
| Invitation timestamp and standalone order-form fallback fixes | **PASS** on live staging over authenticated MCP, as documented above. No new browser run was performed | **PASS** on live staging over authenticated MCP. The revised ChatGPT OrderForm confirmation still awaits a host test |

The first Claude request ran with the per-chat connector disabled. The retry after learner approval produced the tool records and native widgets used for the results above. The other tools still require client-specific evidence where the representative captures and live protocol checks do not cover them. The existing screenshots and recordings were preserved.

The [additional Claude Web staging screenshot](claude-staging-widget-controls.png), captured on 13 December 2026 at 16:21 PKT, shows OrdersTable page 2 with 25 rows beginning at `ORD-003`, the SalesChart product table with ten rows totaling $31,461.50, TaskStatus alongside the `awaiting_approval` text, and the OrderForm's $10.00 estimate and empty `CREATE` field. The three customer-filtered OrdersTable widgets independently show A = 1, B = 0 and C = 0 in tenant A's session. The existing A order is a seed record dated 12 December. **Order submission remains UNVERIFIED** because the 13 December review has no receipt. This capture supplements the original staging media.

Production client checks are pending deployment and are learner-run. For a future synthetic order submission, check for a matching order first, confirm once and match the receipt to the saved order before retrying. In the preflight for the interrupted browser tests, the exact tenant-A fixture customer and 13 December date returned zero orders. No subsequent browser submission was run after the scope moved to production preparation.

The staging PNGs match the verified captures and show no visible credentials. The original Step 18 WebM in Downloads matches its earlier hash and contains one video track and zero audio tracks. The earlier partial Claude WebM was unavailable for a fresh check. Production screenshots and the separate narrated defence remain required by the submission checklist.

| Prompt | Expected call and arguments | Expected result |
| --- | --- | --- |
| List five recent company events | `list_recent_events` with `limit: 5` | Company-scoped events, with unique IDs |
| Show the first two company members | `list_company_members` with `limit: 2, offset: 0` | Active company's member page, subject to permissions |
| Describe the sales database | `describe_schema` with `{}` | Schema summary |
| Give me total revenue | `answer_business_question` with `question: "total_revenue"` | Seeded total |
| Compare flat and normalized totals | `compare_designs` with `question: "total_revenue"` | Results from both designs |
| Show two orders, then the next page | `list_orders` with `limit: 2`, then the cursor | Orders table with pagination, or row summary and next cursor |
| Chart sales by month, then switch to product and table view | `get_sales_summary` with `group_by: "month"`, then `"product"` | Sales chart and table, or totals by group in text |
| Open a new order form | `show_order_form` with `{}` | Order form or instructions for supplying order fields |
| Place a demo order for the seeded customer with one unit of the seeded product | `create_order` with `customer_id, order_date, items: [{product_id, quantity: 1}]` | Confirmation followed by exactly one order receipt. Also submit from the order form |
| Draft the same order | `add_to_draft` with the same business arguments | User-scoped draft contents |
| Show my draft | `view_draft` with `{}` | Draft summary |
| Clear my draft | `clear_draft` with confirmation fields only on the approved retry | Empty draft following approval |
| Recreate and submit my draft | `submit_draft` with confirmation fields only on the approved retry | Order receipt and empty draft |
| List the companies I belong to | `list_my_companies` with `{}` | Memberships and active-company context |
| Show company settings | `get_company_settings` with `{}` | Active company's currency, fiscal month, and threshold |
| Set demo settings to USD, January and a 5000 sales threshold | `update_company_settings` with `currency: "USD", fiscal_year_start: 1, sales_threshold: 5000` | Admin confirmation and updated settings |
| Set the demo sales target, product terms and sign-off steps to the supplied fixtures | `update_company_playbook` with `sales_targets, product_terms, sign_off_steps` | Admin confirmation and updated playbook |
| Invite the controlled demo address as a member | `invite_member` with `email, role: "member"` | Admin confirmation and invitation result |
| Remove the disposable member | `remove_member` with `email` | Admin confirmation and removal. The removed member loses access on the next call |
| What is the return window? Then ask about an unseeded policy | `search_sales_policy` with each `question` | Seeded citation or abstention |
| Find products for the seeded product description | `find_products` with `query` | Ranked tenant-scoped products |
| Add the demo returns rule | `add_policy_document` with `document_id, title, content` | Admin confirmation and passage count. Re-query for the source citation |
| Import one safe demo order from CSV | `bulk_import_orders` with `csv` containing `customer_id,order_date,product_id,quantity` | Confirmation, queued status and import ID |
| Check that import | `get_import_status` with the returned `import_id` | Terminal status and counts for the demo import |
| Generate a sales report for the seeded year | `generate_sales_report` with `year` | Native Task where supported |
| Start a sales report and give me its run ID | `start_sales_report` with `year` | Workflow acknowledgement and run ID. This is the Tasks fallback |
| Check the report | `get_report_status` with `run_id` | Status widget or textual status. Report totals appear after approval |
| Approve the waiting report | `approve_report` with `run_id` | Admin confirmation and publication. Poll to completion |

## Release checks

- [ ] Locally, use MCP Inspector to authenticate, list tools and call an authenticated read. Compare the discovered inventory with this plan.
- [ ] Each host connects through OAuth, uses the intended production issuer, and rejects a revoked or expired session. Verify that a staging token is rejected by production and vice versa using the authorized test harness.
- [ ] Demonstrate that a member cannot perform admin changes. Cancel a confirmation and verify that state stays the same. Verify rejected retries leave state unchanged.
- [ ] Repeat tenant-scoped reads as A, B and C. Confirm each sees its own seeded rows and none of the other tenant fixtures. Confirm another demo user's draft, import and report records stay private where ownership is required.
- [ ] Verify policy evidence is treated as data and instruction-like text causes no secondary action. Test background membership removal and demotion against disposable staging fixtures.
- [ ] Where the host supports Skills, Tasks or Events, record native behavior. Record shared and company skill access, task status and recent events through the available fallback.
- [ ] Capture readable production screenshots for Claude web, Claude Desktop and ChatGPT. Crop credentials, private identifiers, unrelated tabs and other chats.
