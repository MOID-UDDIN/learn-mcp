/**
 * scripts/eval-retrieval.mjs — Run the 12-question retrieval evaluation.
 *
 * Modes:
 *   - Real model (default when .env.neon has STEP_18_WORKERS_AI_API_TOKEN and USE_TEST_EMBEDDER != 1):
 *     Embeds each question with @cf/baai/bge-m3 and queries Neon policy_passages under RLS.
 *   - Deterministic CI mode (USE_TEST_EMBEDDER=1):
 *     Runs completely offline against db/policies.json using the deterministic test embedder.
 *
 * Fails with exit code 1 if found-in-top-three < 100% or correct abstentions < 100%.
 */

import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const __dir = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dir, "..");
const require = createRequire(import.meta.url);
const { Client } = require("pg");

const EMBEDDING_MODEL = "@cf/baai/bge-m3";
const EMBEDDING_DIMENSIONS = 1024;
const DEFAULT_THRESHOLD = Number(process.env.SIMILARITY_THRESHOLD ?? "0.55");

async function loadDevVars() {
  try {
    const text = await readFile(resolve(rootDir, ".env.neon"), "utf8");
    for (const line of text.split(/\r?\n/)) {
      const t = line.trim();
      if (!t || t.startsWith("#") || !t.includes("=")) continue;
      const eq = t.indexOf("=");
      const k = t.slice(0, eq).trim();
      let v = t.slice(eq + 1).trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) {
        v = v.slice(1, -1);
      }
      if (!(k in process.env)) process.env[k] = v;
    }
  } catch {
    // CI or env-only
  }
}

function fnv1a(str, seed = 2166136261) {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

function deterministicTestEmbed(text) {
  const vec = new Array(EMBEDDING_DIMENSIONS).fill(0);
  const normalized = text.toLowerCase().replace(/[^a-z0-9%]+/g, " ").trim();
  if (!normalized) {
    vec[0] = 1;
    return vec;
  }
  const tokens = normalized.split(/\s+/).filter(Boolean);
  const add = (feat, weight) => {
    const idx = fnv1a(feat) % EMBEDDING_DIMENSIONS;
    const sign = (fnv1a(feat, 0x811c9dc5 ^ 0x55555555) & 1) === 0 ? 1 : -1;
    vec[idx] += sign * weight;
  };
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    add(`w:${tok}`, 2.0);
    if (i + 1 < tokens.length) add(`b:${tok}_${tokens[i + 1]}`, 1.5);
    if (tok.length >= 3) {
      for (let j = 0; j <= tok.length - 3; j++) add(`c:${tok.slice(j, j + 3)}`, 0.5);
    }
  }
  let norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0));
  if (norm === 0) {
    vec[0] = 1;
    return vec;
  }
  return vec.map((v) => v / norm);
}

function cosineSim(a, b) {
  let dot = 0;
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i];
  return dot;
}

async function embedBatchReal(texts) {
  const accountId = process.env.STEP_18_CLOUDFLARE_ACCOUNT_ID;
  const token = process.env.STEP_18_WORKERS_AI_API_TOKEN;
  if (!accountId || !token) {
    throw new Error("STEP_18_CLOUDFLARE_ACCOUNT_ID and STEP_18_WORKERS_AI_API_TOKEN required for real eval.");
  }
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`,
    {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ text: texts }),
    },
  );
  const json = await res.json();
  if (!res.ok || !json.success) {
    throw new Error(`Workers AI error (${res.status}): ${JSON.stringify(json.errors ?? json)}`);
  }
  return json.result.data;
}

async function runOffline(evalData, threshold) {
  const policies = JSON.parse(await readFile(resolve(rootDir, "db/policies.json"), "utf8"));
  const corpusByOrg = new Map();
  for (const company of policies.companies) {
    const passages = [];
    for (const doc of company.documents) {
      doc.content.split(/\r?\n/).forEach((lineText, idx) => {
        const content = lineText.trim();
        if (!content) return;
        passages.push({
          document: doc.documentId,
          line: idx + 1,
          content,
          embedding: deterministicTestEmbed(content),
        });
      });
    }
    corpusByOrg.set(company.orgId, passages);
  }

  return evalData.questions.map((q) => {
    const qVec = deterministicTestEmbed(q.question);
    const hits = (corpusByOrg.get(q.orgId) ?? [])
      .map((p) => ({
        document: p.document,
        line: p.line,
        similarity: Number(cosineSim(qVec, p.embedding).toFixed(4)),
      }))
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 3);
    const above = hits.filter((h) => h.similarity >= threshold);
    return { ...q, top3: hits, abstained: above.length === 0, topSim: hits[0]?.similarity ?? 0 };
  });
}

async function runLive(evalData, threshold) {
  const targetEnv = (process.env.TARGET_ENV ?? "dev").toLowerCase();
  const sharedUrl =
    targetEnv === "test"
      ? process.env.STEP_18_TEST_DATABASE_URL
      : process.env.STEP_18_CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE;
  const entUrl =
    targetEnv === "test"
      ? process.env.STEP_18_TEST_ENTERPRISE_DATABASE_URL
      : process.env.STEP_18_CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE;

  if (!sharedUrl || !entUrl) {
    throw new Error("Missing connector URLs for live eval.");
  }

  const qVecs = await embedBatchReal(evalData.questions.map((q) => q.question));
  const results = [];

  for (let i = 0; i < evalData.questions.length; i++) {
    const q = evalData.questions[i];
    const vecLiteral = `[${qVecs[i].join(",")}]`;
    const dbUrl = q.tier === "enterprise" ? entUrl : sharedUrl;
    const client = new Client({ connectionString: dbUrl, connectionTimeoutMillis: 15_000 });
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [q.orgId]);
      const res = await client.query(
        `SELECT document_id AS document, line, ROUND((1 - (embedding <=> $1::vector))::numeric, 4)::float8 AS similarity
         FROM sales.policy_passages
         WHERE org_id = $2
         ORDER BY embedding <=> $1::vector ASC
         LIMIT 3`,
        [vecLiteral, q.orgId],
      );
      await client.query("COMMIT");
      const hits = res.rows.map((r) => ({
        document: r.document,
        line: Number(r.line),
        similarity: Number(r.similarity),
      }));
      const above = hits.filter((h) => h.similarity >= threshold);
      results.push({ ...q, top3: hits, abstained: above.length === 0, topSim: hits[0]?.similarity ?? 0 });
    } finally {
      await client.end().catch(() => {});
    }
  }
  return results;
}

async function main() {
  await loadDevVars();
  const useTest = process.env.USE_TEST_EMBEDDER === "1" || process.env.CI === "true";
  const threshold = useTest
    ? Number(process.env.TEST_SIMILARITY_THRESHOLD ?? "0.18")
    : DEFAULT_THRESHOLD;

  const evalData = JSON.parse(await readFile(resolve(rootDir, "evals/retrieval.json"), "utf8"));
  const results = useTest
    ? await runOffline(evalData, threshold)
    : await runLive(evalData, threshold);

  let answerableTotal = 0;
  let answerableFoundTop3 = 0;
  let abstainTotal = 0;
  let abstainCorrect = 0;

  console.log(`Mode: ${useTest ? "deterministic-test (offline)" : "bge-m3 (live Neon)"} | Threshold: ${threshold}`);
  for (const r of results) {
    if (r.expected === "abstain") {
      abstainTotal++;
      const ok = r.abstained;
      if (ok) abstainCorrect++;
      console.log(`  [${ok ? "PASS" : "FAIL"}] ${r.id} (abstain): topSim=${r.topSim} abstained=${r.abstained}`);
    } else {
      answerableTotal++;
      const above = r.top3.filter((h) => h.similarity >= threshold);
      const ok = !r.abstained && above.some((h) => h.document === r.expected.document && h.line === r.expected.line);
      if (ok) answerableFoundTop3++;
      const topStr = r.top3.map((h) => `${h.document}:${h.line}(${h.similarity})`).join(", ");
      console.log(`  [${ok ? "PASS" : "FAIL"}] ${r.id} (expect ${r.expected.document}:${r.expected.line}): ${topStr}`);
    }
  }

  console.log(`\nFound in top-3: ${answerableFoundTop3}/${answerableTotal}`);
  console.log(`Correct abstentions: ${abstainCorrect}/${abstainTotal}`);

  if (answerableFoundTop3 < answerableTotal || abstainCorrect < abstainTotal) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Eval failed:", err.message);
  process.exit(1);
});
