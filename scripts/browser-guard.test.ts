import assert from "node:assert/strict";
import { test } from "node:test";
import { outputRoots } from "./browser-guard.ts";

test("the CI runner temp dir is an output root alongside the workspace", () => {
  assert.deepEqual(outputRoots({ RUNNER_TEMP: "/home/runner/work/_temp" }), [
    "/workspace",
    "/home/runner/work/_temp",
  ]);
});

test("a missing, blank or relative runner temp dir leaves only the workspace", () => {
  for (const env of [{}, { RUNNER_TEMP: "" }, { RUNNER_TEMP: "tmp" }]) {
    assert.deepEqual(outputRoots(env), ["/workspace"]);
  }
});
