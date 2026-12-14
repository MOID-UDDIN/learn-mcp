import { cloudflare } from "@cloudflare/vite-plugin";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { defineConfig } from "vite";

export default defineConfig(({ command, mode }) => {
  if (command === "serve" && mode === "dev" && existsSync(".dev.vars")) {
    const vars = parseEnv(readFileSync(".dev.vars", "utf8"));
    for (const binding of ["HYPERDRIVE", "HYPERDRIVE_ENTERPRISE"]) {
      const name = `CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_${binding}`;
      if (vars[name]) process.env[name] ??= vars[name];
    }
  }
  return { plugins: [cloudflare({ remoteBindings: false })], server: { host: "localhost", port: 8787, strictPort: true } };
});

