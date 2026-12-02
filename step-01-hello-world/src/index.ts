import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

const GreetInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1, "Name must not be empty.")
    .max(100, "Name must be 100 characters or fewer.")
    .describe("Name of the person to greet."),
});

const GreetOutputSchema = z.object({
  greeting: z.string(),
});

const GetTimeInputSchema = z.object({
  timezone: z
    .string()
    .trim()
    .min(1, "Timezone must not be empty when provided.")
    .optional()
    .describe(
      "Optional IANA timezone (for example, 'Asia/Karachi' or 'America/New_York'). Defaults to 'UTC'.",
    ),
});

const GetTimeOutputSchema = z.object({
  timezone: z.string(),
  utcIsoTime: z.string(),
  formattedTime: z.string(),
});

/**
 * Creates a fresh, stateless McpServer instance for a single request
 * and registers Stockroom's Step 01 tools on it.
 */
function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  server.registerTool(
    "greet",
    {
      description:
        "Greet a Stockroom user by name. Use this when someone asks to say hello or welcome a person.",
      inputSchema: GreetInputSchema,
      outputSchema: GreetOutputSchema,
      annotations: { readOnlyHint: true },
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      description:
        "Get the current date and time, optionally formatted for a specific IANA timezone (defaults to UTC).",
      inputSchema: GetTimeInputSchema,
      outputSchema: GetTimeOutputSchema,
      annotations: { readOnlyHint: true },
    },
    async ({ timezone }) => {
      const targetTimezone = timezone ?? "UTC";
      const now = new Date();
      const utcIsoTime = now.toISOString();

      try {
        const formattedTime = new Intl.DateTimeFormat("en-US", {
          timeZone: targetTimezone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(now);

        return {
          content: [
            {
              type: "text",
              text: `Current time in ${targetTimezone}: ${formattedTime} (UTC ISO: ${utcIsoTime})`,
            },
          ],
          structuredContent: {
            timezone: targetTimezone,
            utcIsoTime,
            formattedTime,
          },
        };
      } catch {
        // Intl.DateTimeFormat throws a RangeError for invalid IANA timezone names.
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Invalid IANA timezone "${targetTimezone}". Please provide a valid IANA timezone such as "UTC", "Asia/Karachi", or "America/New_York".`,
            },
          ],
        };
      }
    },
  );

  return server;
}

// Create the stateless handler once at module scope; it invokes createServer() per request.
const handler = createMcpHandler(createServer);

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/mcp") {
      return handler(request, env, ctx);
    }
    return Promise.resolve(new Response("Not found", { status: 404 }));
  },
} satisfies ExportedHandler<Env>;
