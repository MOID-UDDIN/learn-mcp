/**
 * src/retrieval.ts — Semantic search over sales.policy_passages and
 * sales.products.description_embedding, plus admin-only policy ingestion.
 */

import type { Client } from "pg";
import {
  DEFAULT_SIMILARITY_THRESHOLD,
  type EmbedEnv,
  embedText,
  embedTexts,
  formatPgVector,
  splitPolicyPassages,
} from "./embeddings";

export const MAX_POLICY_CHARS = 20_000;
export const MAX_POLICY_PASSAGES = 100;

export interface PolicyPassageHit {
  document: string;
  line: number;
  content: string;
  similarity: number;
}

export interface PolicySearchResult {
  passages: PolicyPassageHit[];
  abstained: boolean;
  threshold: number;
  message: string;
}

export interface ProductSearchHit {
  product_id: string;
  name: string;
  category_id: string;
  current_price: number;
  description: string;
  similarity: number;
}

export async function searchSalesPolicy(
  client: Client,
  orgId: string,
  question: string,
  embedEnv: EmbedEnv,
  options?: { limit?: number; threshold?: number },
): Promise<PolicySearchResult> {
  const limit = Math.min(Math.max(options?.limit ?? 3, 1), 3);
  const threshold = options?.threshold ?? DEFAULT_SIMILARITY_THRESHOLD;

  const qVec = await embedText(question, embedEnv);
  const vecLiteral = formatPgVector(qVec);

  const res = await client.query<{
    document_id: string;
    line: number;
    content: string;
    similarity: number;
  }>(
    `SELECT
       document_id,
       line,
       content,
       ROUND((1 - (embedding <=> $1::vector))::numeric, 4)::float8 AS similarity
     FROM sales.policy_passages
     WHERE org_id = $2
     ORDER BY embedding <=> $1::vector ASC
     LIMIT $3`,
    [vecLiteral, orgId, limit],
  );

  const above = res.rows
    .filter((r) => r.similarity >= threshold)
    .map((r) => ({
      document: r.document_id,
      line: Number(r.line),
      content: r.content,
      similarity: Number(r.similarity),
    }));

  if (above.length === 0) {
    return {
      passages: [],
      abstained: true,
      threshold,
      message:
        "No policy passage met the similarity threshold. Tell the user plainly that the company's policies do not cover this question and suggest asking their manager.",
    };
  }

  return {
    passages: above,
    abstained: false,
    threshold,
    message: "Cite the document and line number for every rule you use.",
  };
}

export async function findProductsByMeaning(
  client: Client,
  orgId: string,
  query: string,
  embedEnv: EmbedEnv,
  limit = 5,
): Promise<ProductSearchHit[]> {
  const cappedLimit = Math.min(Math.max(limit, 1), 10);
  const qVec = await embedText(query, embedEnv);
  const vecLiteral = formatPgVector(qVec);

  const res = await client.query<{
    product_id: string;
    name: string;
    category_id: string;
    current_price: string;
    description: string;
    similarity: number;
  }>(
    `SELECT
       product_id,
       name,
       category_id,
       current_price::text,
       description,
       ROUND(
         LEAST(
           1.0,
           (1 - (description_embedding <=> $1::vector))
           + CASE
               WHEN UPPER(product_id) = UPPER($4) THEN 0.75
               WHEN name ILIKE '%' || $4 || '%' THEN 0.25
               ELSE 0.0
             END
         )::numeric,
         4
       )::float8 AS similarity
     FROM sales.products
     WHERE org_id = $2
       AND description_embedding IS NOT NULL
     ORDER BY similarity DESC, description_embedding <=> $1::vector ASC
     LIMIT $3`,
    [vecLiteral, orgId, cappedLimit, query.trim()],
  );

  return res.rows.map((r) => ({
    product_id: r.product_id,
    name: r.name,
    category_id: r.category_id,
    current_price: Number(r.current_price),
    description: r.description,
    similarity: Number(r.similarity),
  }));
}

export async function upsertPolicyDocument(
  client: Client,
  orgId: string,
  input: { document_id: string; title: string; content: string },
  embedEnv: EmbedEnv,
): Promise<{ document_id: string; passages_stored: number }> {
  if (input.content.length > MAX_POLICY_CHARS) {
    throw new Error(
      `Document too large: ${input.content.length} characters exceeds the ${MAX_POLICY_CHARS}-character limit.`,
    );
  }
  const passages = splitPolicyPassages(input.content);
  if (passages.length === 0) {
    throw new Error("Document contains no non-empty rule lines.");
  }
  if (passages.length > MAX_POLICY_PASSAGES) {
    throw new Error(
      `Document has ${passages.length} rule lines, exceeding the ${MAX_POLICY_PASSAGES}-line limit.`,
    );
  }

  const vectors = await embedTexts(
    passages.map((p) => p.content),
    embedEnv,
  );

  await client.query(
    `INSERT INTO sales.policy_documents (org_id, document_id, title, updated_at)
     VALUES ($1, $2, $3, now())
     ON CONFLICT (org_id, document_id) DO UPDATE SET title = EXCLUDED.title, updated_at = now()`,
    [orgId, input.document_id, input.title],
  );

  await client.query(
    `DELETE FROM sales.policy_passages WHERE org_id = $1 AND document_id = $2`,
    [orgId, input.document_id],
  );

  for (let i = 0; i < passages.length; i++) {
    const p = passages[i];
    await client.query(
      `INSERT INTO sales.policy_passages (org_id, document_id, line, content, embedding)
       VALUES ($1, $2, $3, $4, $5::vector)`,
      [orgId, input.document_id, p.line, p.content, formatPgVector(vectors[i])],
    );
  }

  return { document_id: input.document_id, passages_stored: passages.length };
}
