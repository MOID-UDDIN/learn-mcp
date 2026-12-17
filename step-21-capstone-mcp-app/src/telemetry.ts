import { tracing } from "cloudflare:workers";
import { z } from "zod";

export const producerTrace = z.string().regex(/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/);

export function currentTraceparent() {
  const context = tracing.getActiveSpan()?.spanContext();
  if (!context) return undefined;
  const flags = context.traceFlags.toString(16).padStart(2, "0");
  return `00-${context.traceId}-${context.spanId}-${flags}`;
}

export function backgroundSpan<T>(
  name: string,
  parents: Iterable<unknown>,
  operation: () => T,
): T {
  return tracing.enterSpan(name, (span) => {
    const traces = new Set<string>();
    for (const parent of parents) {
      const validated = producerTrace.safeParse(parent);
      if (validated.success) traces.add(validated.data);
    }
    if (traces.size) span.setAttribute("stockroom.producer_traceparents", [...traces].join(","));
    return operation();
  });
}

export function sanitizeErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[REDACTED_DB_URL]")
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]")
    .slice(0, 300);
}

export function auditTool(
  orgId: string,
  userId: string,
  tool: string,
  outcome: string,
  startedAtMs: number,
): void {
  const durationMs = Math.round(performance.now() - startedAtMs);
  console.info(
    JSON.stringify({
      event: "mcp.tool_call",
      orgId,
      userId,
      tool,
      outcome,
      durationMs,
    }),
  );
}

export async function auditedOutcome(response: Response): Promise<string> {
  if (!response.ok) return `http_${response.status}`;
  try {
    const text = await response.text();
    if (text.includes('"isError":true') || text.includes('"isError": true')) {
      return "tool_error";
    }
    return "ok";
  } catch {
    return "unknown";
  }
}
