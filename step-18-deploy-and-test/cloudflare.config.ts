import { readFileSync } from "node:fs";
import { bindings, defineConfig, defineWorker, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import releaseBindings from "./release-bindings.json" with { type: "json" };

const accountId = "472218bf3d691faca17ca31ca0a7ddfb";
const resourceIds = ["d1", "kv", "shared", "enterprise"] as const;
type Resource = (typeof resourceIds)[number];
type Mode = "dev" | "staging" | "production";
const localAuthDatabaseId = "18000000-0000-4000-8000-000000000018";

function deploymentMode(mode: string | undefined): Mode {
  switch (mode) {
    case undefined:
    case "development":
    case "test":
    case "dev":
      return "dev";
    case "staging":
      return "staging";
    case "production":
      return "production";
    default:
      throw new Error("Expected --mode dev, staging, or production.");
  }
}

function resourceId(mode: Mode, resource: Resource, local: boolean): string {
  const testId = resource === "d1" ? localAuthDatabaseId :
    "0".repeat(32);
  if (local) return testId;
  const value = mode === "dev" ? process.env[`STEP18_DEV_${resource.toUpperCase()}_ID`] : releaseBindings[mode][resource];
  const pattern = resource === "d1" ? /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i : /^[a-f0-9]{32}$/i;
  if (!value || value === testId || !pattern.test(value)) throw new Error(`Set a valid ${mode} binding ID for ${resource}.`);
  return value;
}

export default defineConfig(({ mode, isPreview }) => {
  const target = deploymentMode(mode);
  if (isPreview) throw new Error("Step 18 deployment uses the isolated dev, staging and production Workers.");

  const name = target === "production" ? "learn-mcp-step-18" : `learn-mcp-step-18-${target}`;
  const local = target === "dev" && process.env.STEP18_REMOTE_DEV !== "1";
  const authUrl = local ? "http://localhost:8787" : `https://${name}.moiduddin555.workers.dev`;
  const imports = `${name}-order-imports`;
  const events = `${name}-events`;
  const workflow = `${name}-generate-sales-report`;
  const devConnection = (binding: string) => {
    const connectionString = local ? process.env[`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`] : undefined;
    return connectionString ? { connectionString } : undefined;
  };
  const ids = Object.fromEntries(resourceIds.map((resource) => [
    resource, resourceId(target, resource, local),
  ])) as Record<Resource, string>;

  if (!local && (new Set(Object.values(ids)).size !== resourceIds.length ||
      Object.values(ids).some((id) => /^0+$/.test(id.replaceAll("-", ""))))) {
    throw new Error("Remote modes require distinct, provisioned resource IDs.");
  }

  const worker = defineWorker({
    name,
    entrypoint,
    compatibilityDate: "2026-12-12",
    workersDev: true,
    previewUrls: false,
    observability: { enabled: true, logs: { enabled: true }, traces: { enabled: true } },
    // Configure domains here once an authorized custom hostname exists.
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
      CompanyEvents: exports.durableObject({ storage: "sqlite" }),
      PasswordKdf: exports.durableObject({ storage: "sqlite" }),
      GenerateSalesReport: exports.workflow({ name: workflow }),
    },
  });

  return {
    accountId,
    worker: {
      ...worker,
      env: {
        AUTH_DB: bindings.d1({ id: ids.d1 }),
        SETTINGS_KV: bindings.kv({ id: ids.kv }),
        HYPERDRIVE: bindings.hyperdrive({ id: ids.shared, dev: devConnection("HYPERDRIVE") }),
        HYPERDRIVE_ENTERPRISE: bindings.hyperdrive({ id: ids.enterprise, dev: devConnection("HYPERDRIVE_ENTERPRISE") }),
        AI: bindings.ai(),
        USER_STATE: bindings.durableObject({ worker, exportName: "UserState" }),
        COMPANY_EVENTS: bindings.durableObject({ worker, exportName: "CompanyEvents" }),
        PASSWORD_KDF: bindings.durableObject({ worker, exportName: "PasswordKdf" }),
        ORDER_IMPORTS_QUEUE: bindings.queue({ name: imports }),
        EVENTS_QUEUE: bindings.queue({ name: events }),
        SALES_REPORT: bindings.workflow({ name: workflow, worker, exportName: "GenerateSalesReport" }),
        BETTER_AUTH_URL: bindings.text(authUrl),
        STEP18_EVAL_CASES: target === "staging" && bindings.text(JSON.stringify(
          readFileSync(new URL("./evals/tool-selection.jsonl", import.meta.url), "utf8")
            .trim().split(/\r?\n/).map((line) => {
              const { id, tool, arguments: args } = JSON.parse(line);
              return { id, tool, arguments: args };
            }),
        )),
        BETTER_AUTH_SECRET: bindings.secret(),
        CONFIRMATION_SECRET: bindings.secret(),
      },
      triggers: [
        triggers.scheduled({ schedule: target === "staging" ? "7,37 * * * *" : "*/2 * * * *" }),
        triggers.queue({ name: imports, maxBatchSize: 10, maxBatchTimeout: 5, maxRetries: 3, deadLetterQueue: `${imports}-dlq` }),
        triggers.queue({ name: `${imports}-dlq`, maxBatchSize: 10, maxBatchTimeout: 5, maxRetries: 1 }),
        triggers.queue({ name: events, maxBatchSize: 10, maxRetries: 3, deadLetterQueue: `${events}-dlq` }),
      ],
    },
  };
});
