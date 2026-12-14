import { env } from "cloudflare:workers";
import { expect, it } from "vitest";
import { producerTrace } from "../../src/telemetry";
import { createTenantEnvelope, tenantKey, tenantObjectName } from "../../src/tenant";

const north = { orgId: "north", userId: "staff" };
const south = { orgId: "south", userId: "staff" };

it("keeps company settings keys separate in Workers KV", async () => {
  const kv = (env as typeof env & { UNIT_KV: KVNamespace }).UNIT_KV;
  await kv.put(tenantKey(north, "settings"), "north defaults");
  await kv.put(tenantKey(south, "settings"), "south defaults");
  expect(await kv.get(tenantKey(north, "settings"))).toBe("north defaults");
  expect(await kv.get(tenantKey(south, "settings"))).toBe("south defaults");
});

it("scopes object names to the company and, for drafts, the user", () => {
  expect(tenantObjectName(north)).not.toBe(tenantObjectName(south));
  const manager = { ...north, userId: "manager" };
  expect(tenantObjectName(north)).not.toBe(tenantObjectName(manager));
  expect(tenantObjectName(north, "org")).toBe(tenantObjectName(manager, "org"));
  expect(() => tenantKey(north, " ")).toThrow();
});

it("gives each background call a unique request ID and retains verified identity", () => {
  const envelope = createTenantEnvelope(north);
  expect(envelope).toMatchObject(north);
  expect(envelope.requestId).not.toBe(createTenantEnvelope(north).requestId);
});

it("accepts only bounded traceparent strings for telemetry", () => {
  expect(producerTrace.safeParse("00-0123456789abcdef0123456789abcdef-0123456789abcdef-01").success).toBe(true);
  expect(producerTrace.safeParse("arbitrary text").success).toBe(false);
});
