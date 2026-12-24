import assert from "node:assert/strict";
import { test } from "node:test";
import type { AgentPlanStep } from "./agent.ts";
import { AGENT_STALE_MS, drivePlan, staleRunReason, type StepOutcome } from "./agent-run.ts";
import { createContinuum, type PhaseTransition } from "./continuum.ts";

function memoryContinuum() {
  const rows: PhaseTransition[] = [];
  return createContinuum({
    async read() {
      return [...rows];
    },
    async append(row) {
      if (rows.some((r) => r.nodeId === row.nodeId && r.seq === row.seq)) return false;
      rows.push(row);
      return true;
    },
  });
}

const step = (id: string, tool: string): AgentPlanStep => ({
  id,
  tool,
  args: {},
  purpose: "",
  successCriteria: "",
});
const plan = [step("a", "library.search"), step("b", "clipping.generate_ideas")];

async function drive(
  continuum: ReturnType<typeof memoryContinuum>,
  outcome: (id: string) => StepOutcome,
) {
  const ran: string[] = [];
  const result = await drivePlan({
    graphId: "g",
    plan,
    continuum,
    async runStep(s) {
      ran.push(s.id);
      return outcome(s.id);
    },
  });
  return { ran, result };
}

test("a plan whose every tool fails reports each step held", async () => {
  const { result } = await drive(memoryContinuum(), () => ({
    kind: "held",
    reason: "TOOL_FAILED",
  }));
  assert.deepEqual(result, {
    kind: "done",
    steps: 2,
    held: ["library.search: TOOL_FAILED", "clipping.generate_ideas: TOOL_FAILED"],
  });
});

test("a resumed plan continues at the held step and leaves landed steps alone", async () => {
  const continuum = memoryContinuum();
  const first = await drive(continuum, (id) =>
    id === "a"
      ? { kind: "landed", evidence: "iteration:a" }
      : { kind: "stop", reason: "MACHINE_STOPPED" },
  );
  assert.deepEqual(first.result, { kind: "stopped", reason: "MACHINE_STOPPED" });

  const second = await drive(continuum, (id) => ({ kind: "landed", evidence: `iteration:${id}` }));
  assert.deepEqual(second.ran, ["b"]);
  assert.deepEqual(second.result, { kind: "done", steps: 2, held: [] });
});

test("an oversized plan stops at the step limit", async () => {
  const big = Array.from({ length: 30 }, (_, i) => step(`s${i}`, "library.search"));
  const ran: string[] = [];
  const result = await drivePlan({
    graphId: "g",
    plan: big,
    continuum: memoryContinuum(),
    async runStep(s) {
      ran.push(s.id);
      return { kind: "landed", evidence: `iteration:${s.id}` };
    },
  });
  assert.equal(ran.length, 25);
  assert.deepEqual(result, { kind: "stopped", reason: "MAX_STEPS" });
});

test("a silent working run is stale, a beating or held one is not", () => {
  const now = Date.parse("2026-01-01T12:00:00Z");
  const old = new Date(now - AGENT_STALE_MS - 1).toISOString();
  const fresh = new Date(now - 1000).toISOString();
  assert.equal(staleRunReason({ status: "stepping", updatedAt: old }, now), "INTERRUPTED");
  assert.equal(
    staleRunReason({ status: "planning", updatedAt: old, deadlineAt: old }, now),
    "DEADLINE",
  );
  assert.equal(staleRunReason({ status: "stepping", updatedAt: fresh }, now), null);
  assert.equal(staleRunReason({ status: "waiting_human", updatedAt: old }, now), null);
});
