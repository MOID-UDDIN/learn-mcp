import { createAuth } from "./auth";

// Schema-only D1 stub for `npx auth generate`. Returns empty introspection results
// so Better Auth emits the full SQLite/D1 DDL without connecting to live D1 or reading secrets.
const emptyStatement = {
  bind: () => emptyStatement,
  all: async () => ({ results: [], success: true, meta: {} }),
  first: async () => null,
  run: async () => ({ results: [], success: true, meta: {} }),
  raw: async () => [],
};

const stubD1 = {
  prepare: () => emptyStatement,
  batch: async () => [],
  exec: async () => ({ count: 0, duration: 0 }),
} as unknown as D1Database;

export const auth = createAuth({
  AUTH_DB: stubD1,
  BETTER_AUTH_SECRET: "schema-generation-placeholder-secret-not-used-at-runtime",
  BETTER_AUTH_URL: "http://localhost:8787",
  PASSWORD_KDF: {
    getByName() { throw new Error("Schema generation cannot perform password operations."); },
  },
});
