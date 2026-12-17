import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

interface DevVars {
  [key: string]: string | undefined;
}

function readDevVars(): DevVars {
  const devVarsPath = resolve(import.meta.dirname, ".env.neon");
  let raw: string;
  try {
    raw = readFileSync(devVarsPath, "utf8");
  } catch {
    throw new Error(
      "vitest.config.ts: .env.neon not found. Copy .env.example to .env.neon and fill in the values.",
    );
  }

  const vars: DevVars = {};
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const eq = t.indexOf("=");
    if (eq < 1) continue;
    const rawVal = t.slice(eq + 1).trim();
    vars[t.slice(0, eq).trim()] =
      (rawVal.startsWith('"') && rawVal.endsWith('"')) ||
      (rawVal.startsWith("'") && rawVal.endsWith("'"))
        ? rawVal.slice(1, -1)
        : rawVal;
  }
  return vars;
}

const vars = readDevVars();

const connectorTestUrl = vars["TEST_DATABASE_URL"];
if (!connectorTestUrl) {
  throw new Error("vitest.config.ts: TEST_DATABASE_URL not found in .env.neon.");
}

const ownerTestUrl = vars["TEST_OWNER_DATABASE_URL"];
if (!ownerTestUrl) {
  throw new Error("vitest.config.ts: TEST_OWNER_DATABASE_URL not found in .env.neon.");
}

for (const connection of [connectorTestUrl, ownerTestUrl]) {
  if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(connection).hostname)) {
    throw new Error("Step 21 integration fixtures require disposable loopback databases.");
  }
}

const betterAuthSecret = vars["BETTER_AUTH_SECRET"] ?? "test-only-placeholder-secret-32x";
const betterAuthUrl = vars["BETTER_AUTH_URL"] ?? "http://localhost:8787";

process.env["CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE"] = connectorTestUrl;

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      remoteBindings: false,
      miniflare: {
        bindings: {
          TEST_DATABASE_URL: ownerTestUrl,
          TEST_CONNECTOR_URL: connectorTestUrl,
          BETTER_AUTH_SECRET: betterAuthSecret,
          CONFIRMATION_SECRET: "vitest-only-step-21-confirmation-key-32-bytes",
          BETTER_AUTH_URL: betterAuthUrl,
        },
      },
    }),
  ],
  test: {
    exclude: [...configDefaults.exclude, "test/unit/**"],
    maxWorkers: 1,
    testTimeout: 60000,
    hookTimeout: 60000,
  },
});
