import assert from "node:assert/strict";
import { test } from "node:test";
import { runReconcilers } from "./reconcile.server.ts";

test("a failing reconciler is reported by name and the rest still run", async (t) => {
  t.mock.method(console, "error", () => {});
  const result = await runReconcilers([
    {
      name: "broken",
      run: async () => {
        throw new Error("down");
      },
    },
    { name: "ok", run: async () => 2 },
  ]);
  assert.deepEqual(result, { counts: { broken: 0, ok: 2 }, failed: ["broken"] });
});
