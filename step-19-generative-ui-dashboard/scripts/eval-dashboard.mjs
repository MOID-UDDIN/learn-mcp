import { readFileSync } from "node:fs";

const cases = JSON.parse(readFileSync(new URL("../evals/dashboard-intents.json", import.meta.url), "utf8"));
const client = process.argv[2];
const evidencePath = process.argv[3];
function json(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}
const fixtures = process.env.STEP19_EVAL_FIXTURES ? json(process.env.STEP19_EVAL_FIXTURES) : {};

if (!["claude", "chatgpt"].includes(client)) {
  console.error("Usage: npm run eval:dashboard -- <claude|chatgpt> [observations.json]");
  process.exit(2);
}

if (!evidencePath) {
  for (const item of cases) {
    const prompt = item.fixture && fixtures[item.fixture]
      ? item.prompt.replace("{{" + item.fixture + "}}", fixtures[item.fixture])
      : item.prompt;
    const args = item.fixture && fixtures[item.fixture]
      ? { ...item.arguments, [item.fixture]: fixtures[item.fixture] }
      : item.arguments;
    console.log(JSON.stringify({ client, ...item, prompt, arguments: args }));
  }
} else {
  const observations = new Map(json(evidencePath).filter((row) => row.client === client).map((row) => [row.id, row]));
  let passed = 0;
  for (const expected of cases) {
    const seen = observations.get(expected.id);
    const matches = seen && seen.tool === expected.tool && seen.widget === expected.widget &&
      seen.rendered === true && seen.unexpectedMutation === false &&
      (!expected.breakdown || seen.breakdown === expected.breakdown) &&
      (!expected.panels || JSON.stringify(seen.panels) === JSON.stringify(expected.panels));
    if (matches) passed++;
    console.log(expected.id, matches ? "PASS" : seen ? "FAIL" : "PENDING");
  }
  console.log(client + " " + passed + "/" + cases.length + " passed");
  if (passed !== cases.length) process.exitCode = 1;
}
