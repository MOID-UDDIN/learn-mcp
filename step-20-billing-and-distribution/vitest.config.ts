import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { configDefaults, defineConfig } from "vitest/config";

/**
 * Test configuration for step-20-billing-and-distribution.
 *
 * Credential separation:
 *
 * - TEST_DATABASE_URL (connector role, test branch):
 *     Used by the Worker under test via the HYPERDRIVE local binding.
 *     forTenant() connects as the least-privilege connector role.
 *     This is what the Worker uses in production too (via Hyperdrive).
 *
 * - TEST_OWNER_DATABASE_URL (owner role, test branch):
 *     Used by test fixtures ONLY (withDb in seedTestOrg, cleanupTestOrg,
 *     rls matrix setup). Owner credentials never reach the Worker.
 *     Exposed to tests as TEST_DATABASE_URL binding so test helpers
 *     that call getTestOwnerUrl() get the owner connection string.
 *
 * This separation enforces the same boundary that exists in production:
 * the Worker runs as the connector role; migrations and fixtures run as the
 * owner role.
 */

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
      "vitest.config.ts: .env.neon not found. " +
        "Copy .env.example to .env.neon and fill in the values.",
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

// Connector URL: used by the Worker's Hyperdrive binding in tests
const connectorTestUrl = vars["TEST_DATABASE_URL"];
if (!connectorTestUrl) {
  throw new Error(
    "vitest.config.ts: TEST_DATABASE_URL not found in .env.neon. " +
      "Add the step-19-test branch connector role connection string.",
  );
}

// Owner URL: used by test fixtures (seeding, cleanup, RLS matrix)
const ownerTestUrl = vars["TEST_OWNER_DATABASE_URL"];
if (!ownerTestUrl) {
  throw new Error(
    "vitest.config.ts: TEST_OWNER_DATABASE_URL not found in .env.neon.",
  );
}

const connectorEnterpriseUrl = vars["TEST_ENTERPRISE_DATABASE_URL"];
const ownerEnterpriseUrl = vars["TEST_ENTERPRISE_OWNER_DATABASE_URL"];

if (!connectorEnterpriseUrl || !ownerEnterpriseUrl || connectorEnterpriseUrl === connectorTestUrl ||
    ownerEnterpriseUrl === ownerTestUrl) {
  throw new Error("Provide distinct shared and enterprise test branch credentials.");
}

for (const connection of [connectorTestUrl, ownerTestUrl, connectorEnterpriseUrl, ownerEnterpriseUrl]) {
  if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(connection).hostname)) {
    throw new Error("Step 19 integration fixtures require disposable loopback databases.");
  }
}

const betterAuthSecret = vars["BETTER_AUTH_SECRET"] ?? "test-only-placeholder-secret-32x";
const betterAuthUrl = vars["BETTER_AUTH_URL"] ?? "http://localhost:8787";

// The @cloudflare/vitest-plugin reads process.env at pool startup to find
// CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_<BINDING> and set localConnectionString.
// Setting it here ensures the plugin sees it before it validates the hyperdrive binding.
process.env["CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE"] = connectorTestUrl;
process.env["CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_ENTERPRISE"] = connectorEnterpriseUrl;

export default defineConfig({
  plugins: [
    cloudflareTest({
      config: true,
      remoteBindings: false,
      miniflare: {
        hyperdrives: {
          HYPERDRIVE_ENTERPRISE: connectorEnterpriseUrl,
        },
        bindings: {
          // TEST_DATABASE_URL in env → owner role for test fixtures (withDb calls)
          TEST_DATABASE_URL: ownerTestUrl,
          TEST_ENTERPRISE_DATABASE_URL: ownerEnterpriseUrl,
          // TEST_CONNECTOR_URL → connector role for RLS isolation tests
          TEST_CONNECTOR_URL: connectorTestUrl,
          TEST_ENTERPRISE_CONNECTOR_URL: connectorEnterpriseUrl,
          BETTER_AUTH_SECRET: betterAuthSecret,
          CONFIRMATION_SECRET: "vitest-only-step-19-confirmation-key-32-bytes",
          BETTER_AUTH_URL: betterAuthUrl,
          USE_TEST_EMBEDDER: "1",
          SIMILARITY_THRESHOLD: "0.18",
          STRIPE_SECRET_KEY: "sk_test_vitest_mock_key_1234567890",
          STRIPE_WEBHOOK_SECRET: "whsec_test_local",
          STRIPE_PRICE_PRO: "price_pro",
          STRIPE_PRICE_TEAM: "price_team",
          CHATGPT_LISTING_MODE: "false",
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

