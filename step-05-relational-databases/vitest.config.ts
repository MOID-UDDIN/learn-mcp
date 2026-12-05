import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vitest/config";

// Read TEST_DATABASE_URL from .dev.vars at config time and inject it as
// DATABASE_URL into the Workers test runtime via miniflare.bindings.
// This overrides the DATABASE_URL value from .dev.vars, ensuring the Worker
// queries the dedicated test branch instead of the development branch.
function getTestDatabaseUrl(): string {
  const devVarsPath = resolve(import.meta.dirname, ".dev.vars");
  let raw: string;
  try {
    raw = readFileSync(devVarsPath, "utf8");
  } catch {
    throw new Error(
      "vitest.config.ts: .dev.vars not found. " +
        "Copy .dev.vars.example to .dev.vars and fill in the values.",
    );
  }

  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq < 1) continue;
    if (t.slice(0, eq).trim() === "TEST_DATABASE_URL") {
      const testUrl = t.slice(eq + 1).trim();
      if (!testUrl) {
        throw new Error(
          "vitest.config.ts: TEST_DATABASE_URL is empty in .dev.vars. " +
            "Set it to the step-05-test Neon branch URL.",
        );
      }
      return testUrl;
    }
  }

  throw new Error(
    "vitest.config.ts: TEST_DATABASE_URL not found in .dev.vars. " +
      "Add it before running tests. Tests must never fall back to DATABASE_URL.",
  );
}

const testDbUrl = getTestDatabaseUrl();

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Override DATABASE_URL with the test branch URL.
      // The Worker's env.DATABASE_URL will point at step-05-test, not step-05-dev.
      // Other bindings (AUTH_DB, BETTER_AUTH_SECRET, etc.) come from .dev.vars unchanged.
      miniflare: {
        bindings: { DATABASE_URL: testDbUrl },
      },
    }),
  ],
  test: {
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});
