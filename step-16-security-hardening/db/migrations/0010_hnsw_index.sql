-- Migration 0010: Add HNSW vector indexes for cosine similarity search.
-- At small table sizes (tens of rows per tenant), Postgres still prefers
-- sequential / bitmap scans because scanning a single heap page is faster
-- than traversing an HNSW graph. HNSW becomes essential at thousands+ rows
-- per tenant (trading ~1-5% recall for sub-10ms approximate nearest-neighbour search).

CREATE INDEX IF NOT EXISTS policy_passages_embedding_hnsw
  ON sales.policy_passages
  USING hnsw (embedding vector_cosine_ops);

CREATE INDEX IF NOT EXISTS products_description_embedding_hnsw
  ON sales.products
  USING hnsw (description_embedding vector_cosine_ops);
