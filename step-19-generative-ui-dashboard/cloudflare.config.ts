import { bindings, defineConfig, defineWorker, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

const name = "learn-mcp-step-19";
const localD1 = "19000000-0000-4000-8000-000000000019";
const localBinding = "0".repeat(32);
const imports = `${name}-order-imports`;
const events = `${name}-events`;
const workflow = `${name}-generate-sales-report`;

function remoteId(key: string, pattern = /^[a-f0-9]{32}$/i): string {
  const value = process.env[`STEP19_${key}_ID`];
  if (!value || !pattern.test(value) || value === localBinding || value === localD1) {
    throw new Error(`Set the isolated Step 19 ${key} ID before deployment.`);
  }
  return value;
}

export default defineConfig(({ mode, isPreview }) => {
  if (isPreview || ![undefined, "dev", "test", "development", "production"].includes(mode)) {
    throw new Error("Use the local dev profile or the isolated production target.");
  }
  const local = mode !== "production";
  const devConnection = (binding: string) => {
    const connectionString = local ? process.env[`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`] : undefined;
    if (!connectionString) return undefined;
    if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(connectionString).hostname)) {
      throw new Error(`${binding} must use disposable loopback Postgres during local development.`);
    }
    return { connectionString };
  };
  const shared = local ? localBinding : remoteId("HYPERDRIVE");
  const enterprise = local ? localBinding : remoteId("HYPERDRIVE_ENTERPRISE");
  if (!local && shared === enterprise) throw new Error("Shared and enterprise Hyperdrive must be distinct.");

  const worker = defineWorker({
    name,
    entrypoint,
    compatibilityDate: "2026-12-14",
    workersDev: true,
    previewUrls: false,
    observability: {
      enabled: true,
      logs: { enabled: true },
      traces: { enabled: true, headSamplingRate: 0.1 },
    },
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
      CompanyEvents: exports.durableObject({ storage: "sqlite" }),
      PasswordKdf: exports.durableObject({ storage: "sqlite" }),
      GenerateSalesReport: exports.workflow({ name: workflow }),
    },
  });

  return {
    accountId: "472218bf3d691faca17ca31ca0a7ddfb",
    worker: {
      ...worker,
      env: {
        AUTH_DB: bindings.d1({ id: local ? localD1 : remoteId("D1", /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i) }),
        SETTINGS_KV: bindings.kv({ id: local ? localBinding : remoteId("KV") }),
        HYPERDRIVE: bindings.hyperdrive({ id: shared, dev: devConnection("HYPERDRIVE") }),
        HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: enterprise, dev: devConnection("HYPERDRIVE_ENTERPRISE") }),
        AI: bindings.ai(),
        USER_STATE: bindings.durableObject({ worker, exportName: "UserState" }),
        COMPANY_EVENTS: bindings.durableObject({ worker, exportName: "CompanyEvents" }),
        PASSWORD_KDF: bindings.durableObject({ worker, exportName: "PasswordKdf" }),
        ORDER_IMPORTS_QUEUE: bindings.queue({ name: imports }),
        EVENTS_QUEUE: bindings.queue({ name: events }),
        SALES_REPORT: bindings.workflow({ name: workflow, worker, exportName: "GenerateSalesReport" }),
        BETTER_AUTH_URL: bindings.text(local ? "http://localhost:8787" : `https://${name}.moiduddin555.workers.dev`),
        BETTER_AUTH_SECRET: bindings.secret(),
        CONFIRMATION_SECRET: bindings.secret(),
      },
      triggers: [
        ...(!local ? [triggers.scheduled({ schedule: "7,37 * * * *" })] : []),
        triggers.queue({ name: imports, maxBatchSize: 10, maxBatchTimeout: 5, maxRetries: 3, deadLetterQueue: `${imports}-dlq` }),
        triggers.queue({ name: `${imports}-dlq`, maxBatchSize: 10, maxBatchTimeout: 5, maxRetries: 1 }),
        triggers.queue({ name: events, maxBatchSize: 10, maxRetries: 3, deadLetterQueue: `${events}-dlq` }),
      ],
    },
  };
});

