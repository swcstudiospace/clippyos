import assert from "node:assert/strict";
import { test } from "node:test";
import { createContinuum, type PhaseStore, type PhaseTransition } from "./continuum.ts";

function memoryStore(): PhaseStore {
  const rows: PhaseTransition[] = [];
  return {
    async read(graphId) {
      return rows.filter((row) => row.graphId === graphId);
    },
    async append(row) {
      const taken = rows.some(
        (r) => r.graphId === row.graphId && r.nodeId === row.nodeId && r.seq === row.seq,
      );
      if (!taken) rows.push(row);
      return !taken;
    },
  };
}

test("only one of two concurrent claims on a node wins", async () => {
  const continuum = createContinuum(memoryStore());
  const claims = await Promise.all([continuum.enter("g", "run"), continuum.enter("g", "run")]);
  assert.deepEqual(claims.sort(), [false, true]);
});

test("a node never lands without evidence and never leaves landed", async () => {
  const continuum = createContinuum(memoryStore());
  await continuum.enter("g", "n");
  assert.equal(await continuum.send("g", "n", "LAND", "  "), false);
  assert.equal(await continuum.send("g", "n", "LAND", "iteration:1"), true);
  assert.equal(await continuum.hold("g", "n", "late"), false);
  assert.equal(await continuum.enter("g", "n"), false);
  assert.equal((await continuum.nodes("g")).get("n")?.state, "landed");
});

test("landHeld lands only the nodes held for that reason", async () => {
  const continuum = createContinuum(memoryStore());
  await continuum.hold("g", "parked", "MEDIA_FETCH");
  await continuum.hold("g", "broken", "TOOL_FAILED");
  await continuum.landHeld("g", "MEDIA_FETCH", "iteration:9");
  const nodes = await continuum.nodes("g");
  assert.equal(nodes.get("parked")?.state, "landed");
  assert.equal(nodes.get("broken")?.state, "held");
});
