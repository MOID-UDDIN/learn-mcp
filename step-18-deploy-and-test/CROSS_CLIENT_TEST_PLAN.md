# Step 18 cross-client test plan

Status: pending execution. Use the same prompts in claude.ai, Claude Desktop, and ChatGPT with the Step 18 production connector once the release is approved. Start each session with a fresh OAuth connection and a different run marker. Use disposable demo companies A and B on shared storage and C on enterprise storage. Seed distinct orders, customers, products, and policy passages. Have a demo admin, member, and removable member. Use provider-controlled demo email addresses for invitations.

For each row, record the host, build version, date, tool and arguments actually observed, outcome, widget or fallback, and sanitized request ID. Mark pass, fail, or unsupported by host with fallback verified. A model's prose alone is insufficient. Repeat each widget follow-up through its controls where supported. Plain-text results should convey the same business outcome and usable IDs. Review and explicitly approve only demo writes.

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
