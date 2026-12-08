/**
 * src/embeddings.ts — Workers AI bge-m3 embeddings (1,024 dimensions),
 * deterministic test embedder for CI/unit tests, and passage splitting.
 */

export const EMBEDDING_MODEL = "@cf/baai/bge-m3";
export const EMBEDDING_DIMENSIONS = 1024;
export const DEFAULT_SIMILARITY_THRESHOLD = 0.55;

export interface EmbedEnv {
  AI?: Ai;
  USE_TEST_EMBEDDER?: string;
}

/**
 * Validate that a candidate vector has exactly 1,024 finite numbers.
 * Fails loudly on dimension mismatches or non-numeric entries.
 */
export function validateVector(vec: unknown): number[] {
  if (!Array.isArray(vec)) {
    throw new Error(`Invalid embedding: expected an array, got ${typeof vec}.`);
  }
  if (vec.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `Embedding dimension mismatch: expected ${EMBEDDING_DIMENSIONS}, got ${vec.length}.`,
    );
  }
  for (let i = 0; i < vec.length; i++) {
    const v = vec[i];
    if (typeof v !== "number" || !Number.isFinite(v)) {
      throw new Error(`Invalid embedding value at index ${i}: expected finite number.`);
    }
  }
  return vec as number[];
}

export function formatPgVector(vec: number[]): string {
  const valid = validateVector(vec);
  return `[${valid.join(",")}]`;
}

function fnv1a(str: string, seed = 2166136261): number {
  let h = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

/**
 * Deterministic 1,024-dimension unit vector for offline unit tests and CI.
 * Uses token unigrams, bigrams, and character trigrams hashed into 1,024 buckets
 * so lexical/semantic overlap yields high cosine similarity while unrelated
 * queries stay below the abstention threshold.
 */
export function deterministicTestEmbed(text: string): number[] {
  const vec = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
  const normalized = text
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, " ")
    .trim();

  if (!normalized) {
    vec[0] = 1;
    return vec;
  }

  const tokens = normalized.split(/\s+/).filter(Boolean);
  const addFeature = (feat: string, weight: number) => {
    const idx = fnv1a(feat) % EMBEDDING_DIMENSIONS;
    const sign = (fnv1a(feat, 0x811c9dc5 ^ 0x55555555) & 1) === 0 ? 1 : -1;
    vec[idx] += sign * weight;
  };

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    addFeature(`w:${tok}`, 2.0);
    if (i + 1 < tokens.length) {
      addFeature(`b:${tok}_${tokens[i + 1]}`, 1.5);
    }
    if (tok.length >= 3) {
      for (let j = 0; j <= tok.length - 3; j++) {
        addFeature(`c:${tok.slice(j, j + 3)}`, 0.5);
      }
    }
  }

  let norm = 0;
  for (let i = 0; i < vec.length; i++) {
    norm += vec[i] * vec[i];
  }
  norm = Math.sqrt(norm);
  if (norm === 0) {
    vec[0] = 1;
    return vec;
  }
  for (let i = 0; i < vec.length; i++) {
    vec[i] = vec[i] / norm;
  }
  return validateVector(vec);
}

/**
 * Embed one or more texts using Workers AI (@cf/baai/bge-m3, 1,024 dimensions),
 * or the deterministic test embedder when USE_TEST_EMBEDDER=1.
 */
export async function embedTexts(
  texts: string[],
  env: EmbedEnv,
): Promise<number[][]> {
  if (texts.length === 0) {
    return [];
  }

  if (env.USE_TEST_EMBEDDER === "1" || env.USE_TEST_EMBEDDER === "true") {
    return texts.map((t) => deterministicTestEmbed(t));
  }

  if (!env.AI) {
    throw new Error("Workers AI binding (AI) is not configured.");
  }

  const result = (await env.AI.run(EMBEDDING_MODEL, { text: texts })) as {
    data?: unknown[];
  };

  if (!result || !Array.isArray(result.data) || result.data.length !== texts.length) {
    throw new Error(
      `Workers AI ${EMBEDDING_MODEL} returned unexpected output length (expected ${texts.length}).`,
    );
  }

  return result.data.map((vec) => validateVector(vec));
}

export async function embedText(text: string, env: EmbedEnv): Promise<number[]> {
  const [vec] = await embedTexts([text], env);
  return vec;
}

/**
 * Split a policy document into one passage per non-empty rule line,
 * preserving the 1-based line number for exact citations.
 */
export function splitPolicyPassages(
  content: string,
): Array<{ line: number; content: string }> {
  const lines = content.split(/\r?\n/);
  const passages: Array<{ line: number; content: string }> = [];
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    passages.push({ line: i + 1, content: trimmed });
  }
  return passages;
}
