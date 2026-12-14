import { z } from "zod";

const EvalCases = z.array(z.object({
  id: z.string().regex(/^(0[1-9]|[12][0-9]|30)$/),
  tool: z.string().regex(/^[a-z_]+$/),
  arguments: z.record(z.string(), z.union([z.string(), z.number()])),
})).length(30);

export function evalArgumentMatches(config: unknown, tool: string, input: unknown) {
  if (typeof config !== "string") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(config);
  } catch {
    return [];
  }
  const cases = EvalCases.safeParse(parsed);
  if (!cases.success || new Set(cases.data.map(({ id }) => id)).size !== 30) return [];
  const args = z.record(z.string(), z.unknown()).safeParse(input ?? {});
  if (!args.success) return [];
  return cases.data.filter((entry) => entry.tool === tool).map((entry) => ({
    case: entry.id,
    argumentsMatch: Object.entries(entry.arguments).every(([key, value]) =>
      Object.hasOwn(args.data, key) && args.data[key] === value),
  }));
}
