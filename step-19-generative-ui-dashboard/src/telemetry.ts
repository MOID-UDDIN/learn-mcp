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
