import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/**
 * Deliberately poorly designed tool example for Step 02 comparison ONLY.
 * Do NOT import or register this function in src/index.ts.
 */
export function registerBadToolExample(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    "manage_data",
    {
      // Anti-pattern: vague name, empty description, mixed read/write/delete actions,
      // loose schema without constraints or parameter descriptions, no outputSchema,
      // no safety annotations, and raw thrown errors.
      description: "",
      inputSchema: z.object({
        action: z.string(),
        id: z.string().optional(),
        data: z.any().optional(),
      }),
    },
    async ({ action, id, data }) => {
      if (action === "get") {
        const item = await kv.get(id ?? "");
        if (!item) {
          throw new Error("Not found");
        }
        return {
          content: [{ type: "text", text: item }],
        };
      }

      if (action === "save") {
        const key = id ?? String(Date.now());
        await kv.put(key, JSON.stringify(data));
        return {
          content: [{ type: "text", text: "ok" }],
        };
      }

      if (action === "remove") {
        await kv.delete(id ?? "");
        return {
          content: [{ type: "text", text: "done" }],
        };
      }

      throw new Error("Unknown action");
    },
  );
}
