import assert from "node:assert/strict";
import releaseBindings from "../release-bindings.json" with { type: "json" };

const ids = ["staging", "production"].flatMap((mode) => {
  return ["d1", "kv", "shared", "enterprise"].map((kind) => {
    const id = releaseBindings[mode]?.[kind];
    const format = kind === "d1" ? /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i : /^[a-f0-9]{32}$/i;
    assert.ok(typeof id === "string" && format.test(id) && !/^0+$/.test(id.replaceAll("-", "")),
      `Invalid ${mode} ${kind} binding ID.`);
    return id.toLowerCase().replaceAll("-", "");
  });
});
assert.equal(new Set(ids).size, ids.length, "Staging and production require distinct binding IDs.");
