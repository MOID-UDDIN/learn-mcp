import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from "@modelcontextprotocol/server";
import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

interface GreetResponseBody {
  jsonrpc: string;
  id: number;
  result?: {
    content?: Array<{ type: string; text: string }>;
    structuredContent?: { greeting: string };
    isError?: boolean;
  };
}

describe("learn-mcp-step-01 stateless concurrency", () => {
  it("handles 20 concurrent 2026-07-28 greet requests without initialize or state leakage", async () => {
    const names = Array.from({ length: 20 }, (_, index) => `User-${index + 1}`);

    const requests = names.map((name, index) => {
      const request = new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          Host: "localhost",
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          "MCP-Protocol-Version": "2026-07-28",
          "Mcp-Method": "tools/call",
          "Mcp-Name": "greet",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: index + 1,
          method: "tools/call",
          params: {
            name: "greet",
            arguments: { name },
            _meta: {
              [PROTOCOL_VERSION_META_KEY]: "2026-07-28",
              [CLIENT_INFO_META_KEY]: {
                name: "vitest-concurrency-test",
                version: "1.0.0",
              },
              [CLIENT_CAPABILITIES_META_KEY]: {},
            },
          },
        }),
      });

      return exports.default.fetch(request);
    });

    const responses = await Promise.all(requests);

    for (let index = 0; index < names.length; index++) {
      const response = responses[index];
      const expectedName = names[index];
      const expectedGreeting = `Hello, ${expectedName}! Welcome to Stockroom.`;

      expect(response.status).toBe(200);
      expect(response.headers.get("mcp-session-id")).toBeNull();

      const body = (await response.json()) as GreetResponseBody;
      expect(body.jsonrpc).toBe("2.0");
      expect(body.id).toBe(index + 1);
      expect(body.result?.isError).not.toBe(true);
      expect(body.result?.content?.[0]?.text).toBe(expectedGreeting);
      expect(body.result?.structuredContent?.greeting).toBe(expectedGreeting);
    }
  });
});
