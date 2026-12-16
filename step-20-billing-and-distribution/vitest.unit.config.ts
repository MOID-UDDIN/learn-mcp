import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest({
    remoteBindings: false,
    miniflare: {
      compatibilityDate: "2026-12-10",
      kvNamespaces: ["UNIT_KV"],
    },
  })],
  test: { include: ["test/unit/**/*.test.ts"] },
});
