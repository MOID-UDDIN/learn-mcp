import { bindings, defineConfig, defineWorker, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Remote resource IDs per release mode. The committed template holds empty
// strings: fill it in (or export STEP21_<MODE>_D1_ID / _HYPERDRIVE_ID) only
// after provisioning the isolated staging/production resources. Deployment
// refuses to run with placeholder IDs.
import releaseBindingsJson from "./release-bindings.json" with { type: "json" };

const accountId = "f624c04646794b2778349a2e0c13f730";
const localD1 = "21000000-0000-4000-8000-000000000021";
const localBinding = "0".repeat(32);
const resources = ["d1", "hyperdrive"] as const;
type Resource = (typeof resources)[number];
type Mode = "dev" | "staging" | "production";
type ReleaseMode = Exclude<Mode, "dev">;
const releaseBindings: Record<ReleaseMode, Record<Resource, string>> = releaseBindingsJson;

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
  const placeholder = resource === "d1" ? localD1 : localBinding;
  if (local) return placeholder;
  const envValue = process.env[`STEP21_${mode.toUpperCase()}_${resource.toUpperCase()}_ID`];
  const value = envValue || releaseBindings[mode as ReleaseMode][resource];
  const pattern = resource === "d1"
    ? /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
    : /^[a-f0-9]{32}$/i;
  if (!value || !pattern.test(value) || value === placeholder) {
    throw new Error(
      `Set the isolated Step 21 ${mode} ${resource} ID (release-bindings.json or STEP21_${mode.toUpperCase()}_${resource.toUpperCase()}_ID) before deployment.`,
    );
  }
  return value;
}

export default defineConfig(({ mode, isPreview }) => {
  const target = deploymentMode(mode);
  if (isPreview) throw new Error("Step 21 deployment uses the isolated dev, staging and production Workers.");

  const name = target === "production" ? "learn-mcp-step-21" : `learn-mcp-step-21-${target}`;
  const local = target === "dev";
  const authUrl = local ? "http://localhost:8787" : `https://${name}.moiduddin32.workers.dev`;

  const devConnection = (binding: string) => {
    const connectionString = local ? process.env[`CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`] : undefined;
    if (!connectionString) return undefined;
    if (!["localhost", "127.0.0.1", "[::1]"].includes(new URL(connectionString).hostname)) {
      throw new Error(`${binding} must use disposable loopback Postgres during local development.`);
    }
    return { connectionString };
  };

  const ids = Object.fromEntries(resources.map((resource) => [
    resource, resourceId(target, resource, local),
  ])) as Record<Resource, string>;
  if (!local && new Set(Object.values(ids)).size !== resources.length) {
    throw new Error("Remote modes require distinct, provisioned resource IDs.");
  }

  const worker = defineWorker({
    name,
    entrypoint,
    compatibilityDate: "2026-12-16",
    workersDev: true,
    previewUrls: false,
    observability: {
      enabled: true,
      logs: { enabled: true },
      traces: { enabled: true, headSamplingRate: 0.1 },
    },
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
      PasswordKdf: exports.durableObject({ storage: "sqlite" }),
    },
  });

  return {
    accountId,
    worker: {
      ...worker,
      env: {
        AUTH_DB: bindings.d1({ id: ids.d1 }),
        HYPERDRIVE: bindings.hyperdrive({ id: ids.hyperdrive, dev: devConnection("HYPERDRIVE") }),
        USER_STATE: bindings.durableObject({ worker, exportName: "UserState" }),
        PASSWORD_KDF: bindings.durableObject({ worker, exportName: "PasswordKdf" }),
        BETTER_AUTH_URL: bindings.text(authUrl),
        BETTER_AUTH_SECRET: bindings.secret(),
        CONFIRMATION_SECRET: bindings.secret(),
      },
      triggers: [],
    },
  };
});
