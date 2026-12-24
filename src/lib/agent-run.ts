/** Pure control flow of an agent run over its phase graph. Effects are injected. */
import { AGENT_MAX_STEPS, type AgentPlanStep } from "./agent.ts";
import type { Continuum } from "./continuum.ts";

export type StepOutcome =
  /** The step did its work; `evidence` points at the stored proof. */
  | { kind: "landed"; evidence: string }
  /** The step did not do its work; the plan goes on and the run cannot succeed. */
  | { kind: "held"; reason: string }
  /** The run parks or ends here (human, resource, cancel, deadline, fatal error). */
  | { kind: "stop"; reason: string };

export type PlanResult =
  | { kind: "stopped"; reason: string }
  | { kind: "done"; held: string[]; steps: number };

export function stepNodeId(step: AgentPlanStep, index: number): string {
  return `step:${index}:${step.id}`;
}

/**
 * Walk the persisted plan. Landed steps are never run again, so a resumed run continues at the
 * held step. A step left active belongs to another executor (or a dead one awaiting the
 * reconciler) and is never run over.
 */
export async function drivePlan(input: {
  graphId: string;
  plan: AgentPlanStep[];
  continuum: Continuum;
  runStep(step: AgentPlanStep, index: number): Promise<StepOutcome>;
}): Promise<PlanResult> {
  const { graphId, plan, continuum } = input;
  const before = await continuum.nodes(graphId);
  const held: string[] = [];
  let steps = 0;
  for (const [index, step] of plan.entries()) {
    if (index >= AGENT_MAX_STEPS) return { kind: "stopped", reason: "MAX_STEPS" };
    const nodeId = stepNodeId(step, index);
    const finish = step.tool === "clipping.finish";
    steps = index + 1;
    if (before.get(nodeId)?.state === "landed") {
      if (finish) break;
      continue;
    }
    if (!(await continuum.enter(graphId, nodeId)))
      return { kind: "stopped", reason: "STEP_CLAIMED" };
    const outcome = await input.runStep(step, index);
    if (outcome.kind === "landed") {
      await continuum.send(graphId, nodeId, "LAND", outcome.evidence);
      if (finish) break;
      continue;
    }
    await continuum.hold(graphId, nodeId, outcome.reason);
    if (outcome.kind === "stop") return { kind: "stopped", reason: outcome.reason };
    held.push(`${step.tool}: ${outcome.reason}`);
  }
  return { kind: "done", held, steps };
}

/** A running run with no heartbeat for this long has lost its process. */
export const AGENT_STALE_MS = 3 * 60_000;
export const AGENT_HEARTBEAT_MS = 30_000;

/** Why a run that claims to be working should be held instead, or null. */
export function staleRunReason(
  run: { status: string; updatedAt?: string | null; deadlineAt?: string | null },
  now = Date.now(),
): "DEADLINE" | "INTERRUPTED" | null {
  if (!["queued", "planning", "stepping", "backoff"].includes(run.status)) return null;
  const beat = Date.parse(run.updatedAt ?? "");
  // A live executor enforces its own deadline between steps and keeps beating.
  if (Number.isFinite(beat) && now - beat < AGENT_STALE_MS) return null;
  return run.deadlineAt && Date.parse(run.deadlineAt) < now ? "DEADLINE" : "INTERRUPTED";
}
