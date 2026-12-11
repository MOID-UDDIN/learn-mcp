https://learn-mcp-step-08.moiduddin990.workers.dev/mcp

## Step 08: Semantic Search with pgvector — Notes & Evidence

### Live Deployment & Endpoints
- **MCP Endpoint:** `https://learn-mcp-step-08.moiduddin990.workers.dev/mcp` (`401` with `WWW-Authenticate` when unauthenticated)
- **Protected Resource Metadata:** `https://learn-mcp-step-08.moiduddin990.workers.dev/.well-known/oauth-protected-resource/mcp` (`200 OK`)
- **Deployed Version ID:** `c49f5f4f-80cf-4afb-adce-5e578caf1bcf`

### Retrieval Evaluation (`evals/retrieval.json`)
- **Chosen Similarity Threshold:** `0.55` (tuned between highest off-topic score `0.429` and lowest answerable score `0.6886`)
- **Real Model (`@cf/baai/bge-m3`, 1,024 dimensions, live Neon):**
  - Found in top-3: **10/10** (all 10 answerable questions ranked #1 with cosine similarity `0.6886`–`0.8196`)
  - Correct abstentions: **2/2** (`q6-demo-abstain` = `0.429`, `q12-atlas-abstain` = `0.4018`)
- **Deterministic CI Mode (`USE_TEST_EMBEDDER=1`, threshold `0.18`):**
  - Found in top-3: **10/10**
  - Correct abstentions: **2/2**

### Product-Code Comparison & Hybrid Search Decision
Tested three exact product-code queries (`PROD-01`, `PROD-04`, `PROD-10`) against `org_atlas_coldchain` with `@cf/baai/bge-m3`:
- `PROD-01`: semantic top-1 = `PROD-04` (`0.343`) | keyword top-1 = `PROD-01`
- `PROD-04`: semantic top-1 = `PROD-10` (`0.3199`) | keyword top-1 = `PROD-04`
- `PROD-10`: semantic top-1 = `PROD-03` (`0.3731`) | keyword top-1 = `PROD-10`

Because pure semantic search missed 3/3 exact product codes, `find_products` adds a lightweight hybrid exact-code/name boost (`CASE WHEN UPPER(product_id) = UPPER($4) THEN 0.75 WHEN name ILIKE '%' || $4 || '%' THEN 0.25 ELSE 0.0 END`) on top of cosine similarity.

### HNSW Index, `EXPLAIN`, and Cost Estimation
- **Before HNSW (`0009`):** `Bitmap Heap Scan on policy_passages` + `Sort` (`0.216 ms`, `shared hit=53`)
- **After HNSW (`0010_hnsw_index.sql`):** `Seq Scan on policy_passages` + `Sort` (`4.488 ms` cold buffer read) — at 6–8 passages per company, Postgres correctly prefers a sequential/bitmap scan over traversing the HNSW graph because scanning one heap page is faster and exact. HNSW (`USING hnsw (embedding vector_cosine_ops)`) becomes beneficial once a table reaches thousands+ rows per tenant.
- **Storage & Workers AI Cost Estimate (per 1,000 passages):**
  - **pgvector storage:** 1,024 float32 dimensions × 4 bytes = `4,096` bytes (~4 KB) per vector + ~200 B text/metadata ≈ **~4.3 MB** per 1,000 passages (plus ~1.5–2× for HNSW index overhead, ~10–12 MB total).
  - **Workers AI (`@cf/baai/bge-m3`):** ~30–50 tokens per rule passage → ~40,000 tokens per 1,000 passages, well within the Cloudflare Workers AI daily free allowance (10,000 Neurons/day) and ~$0.012 per 1M tokens beyond it (less than **$0.001** per 1,000 passages).

### Remaining Learner Checklist Items
- [x] Connect `https://learn-mcp-step-08.moiduddin990.workers.dev/mcp` in **Claude** and **ChatGPT** and test both company accounts (`demo-rep@stockroom.example` and `atlas-admin@atlas.example`)
- [x] Save `claude.png` and `chatgpt.png` screenshots showing a cited policy answer and an abstention (verified valid PNGs)
- [ ] Answer the 10 practice questions in your own words (`Practice: 1 ..., 2 ...`)
- [x] Record your 5-minute project defence and add its link below
- [ ] Add your 3-line **Reflection** (what I learned, what was hard and how I got past it, what I will learn next on my own)
- [ ] Commit, tag `step-08-done`, and push in GitHub Desktop

### Project Defence
- **Video link:** https://youtu.be/7a1Qy1YO4Rw

### Reflection
- *What I learned:* (fill in)
- *What was hard and how I got past it:* (fill in)
- *What I will learn next on my own:* (fill in)

### Product Isolation Verification (Live Connector Role Evidence)
- **Verdict:** **NOT a cross-tenant data leak.** `PROD-01`–`PROD-09` are independently seeded, tenant-owned rows copied into each company's `org_id` by [db/embed.js](file:///d:/learn-mcp/step-08-semantic-search-pgvector/db/embed.js#L130-L154); `PROD-10` exists only under `org_atlas_coldchain`.
- **Database `org_id` ownership (`stockroom_connector`, `rolbypassrls=false`):**
  - `PROD_SHARED` (`neondb`): `org_demo_stockroom` has 9 rows (`org_id = 'org_demo_stockroom'`, `PROD-01`..`PROD-09`); `org_atlas_coldchain` has `0` rows in `neondb`.
  - `PROD_ENTERPRISE` (`enterprise_tenant`): `org_atlas_coldchain` has 10 rows (`org_id = 'org_atlas_coldchain'`, `PROD-01`..`PROD-09` + `PROD-10`).
- **Tenant routing (`sales.tenants` in `neondb`):** `org_demo_stockroom` defaults to `shared` (`HYPERDRIVE`); `org_atlas_coldchain` routes to `enterprise` (`HYPERDRIVE_ENTERPRISE`).
- **Forced RLS on `sales.products`:** `relrowsecurity=true`, `relforcerowsecurity=true`, policy `tenant_isolation` (`org_id = current_setting('app.tenant_id', true)`). Querying `sales.products` as `stockroom_connector` without `app.tenant_id` set returns `0` rows on both databases.
- **`find_products` isolation:** Executes inside `forTenantContext` (`set_config('app.tenant_id', liveAuth.orgId, true)`) with `WHERE org_id = $2`.

### Live Client Testing
- Screenshots saved in [step-08-semantic-search-pgvector/](file:///d:/learn-mcp/step-08-semantic-search-pgvector/): `claude.png` and `chatgpt.png`.
- Live test accounts provisioned and linked in `learn-mcp-step-08-auth` D1: `demo-rep@stockroom.example` (`org_demo_stockroom`, shared tier) and `atlas-admin@atlas.example` (`org_atlas_coldchain`, enterprise tier).

## Reflection

I learned how embeddings and pgvector enable semantic search over company documents.
Understanding similarity scores and tenant-scoped retrieval was challenging, so I reviewed policy searches and abstention results.
I will study embeddings, vector indexes and retrieval evaluation independently.
