/**
 * scripts/check-release-resources.mjs
 *
 * Validates release-bindings.json (or the STEP21_<MODE>_<RESOURCE>_ID
 * overrides) before any staging or production deploy: both modes need valid,
 * distinct, isolated D1 and Hyperdrive IDs. The committed template ships empty
 * strings, so this check fails until the learner provisions Step 21's own
 * remote resources and fills the IDs in. It never contacts Cloudflare.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const modes = ["staging", "production"];
const kinds = ["d1", "hyperdrive"];
const bindings = JSON.parse(readFileSync(new URL("../release-bindings.json", import.meta.url), "utf8"));

const ids = [];
for (const mode of modes) {
  for (const kind of kinds) {
    const override = process.env[`STEP21_${mode.toUpperCase()}_${kind.toUpperCase()}_ID`];
    const id = override || bindings[mode]?.[kind];
    const format = kind === "d1"
      ? /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
      : /^[a-f0-9]{32}$/i;
    assert.ok(
      typeof id === "string" && format.test(id) && !/^0+$/.test(id.replaceAll("-", "")),
      `Invalid or missing ${mode} ${kind} binding ID. Provision the isolated Step 21 resource and fill release-bindings.json (or export STEP21_${mode.toUpperCase()}_${kind.toUpperCase()}_ID).`,
    );
    ids.push(id.toLowerCase().replaceAll("-", ""));
  }
}
assert.equal(new Set(ids).size, ids.length, "Staging and production require distinct binding IDs across D1 and Hyperdrive.");
console.log("Release bindings check passed: staging and production have distinct, valid D1 and Hyperdrive IDs.");
