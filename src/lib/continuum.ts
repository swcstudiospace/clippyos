/**
 * Graph Phase Continuum: the persisted, append-only phase graph behind agent work.
 *
 * Same states, events and guards as the estate phase machine (1.1.0), restricted to the events
 * ClippyOS emits (no gate events). A node's history is its stored transitions; nothing about it
 * lives only in process memory. `seq` is unique per node, so of two writers appending from the
 * same state exactly one wins — that is the claim.
 */

export type PhaseState = "proposed" | "active" | "held" | "landed";
export type PhaseEvent = "ACTIVATE" | "HOLD" | "RESUME" | "REPROPOSE" | "LAND";

export type PhaseTransition = {
  graphId: string;
  nodeId: string;
  seq: number;
  from: PhaseState;
  to: PhaseState;
  event: PhaseEvent;
  /** Hold reason, or the evidence reference of a landing. */
  note: string | null;
  at: string;
};

export type PhaseNode = { state: PhaseState; seq: number; note: string | null };

export type PhaseStore = {
  read(graphId: string): Promise<PhaseTransition[]>;
  /** False when `(graphId, nodeId, seq)` already exists. */
  append(row: PhaseTransition): Promise<boolean>;
};

const EDGES: Record<PhaseState, Partial<Record<PhaseEvent, PhaseState>>> = {
  proposed: { ACTIVATE: "active" },
  active: { HOLD: "held", LAND: "landed" },
  held: { RESUME: "active", REPROPOSE: "proposed" },
  landed: {},
};

/** Target state, or null when the machine refuses the event (LAND needs evidence). */
export function nextPhase(
  state: PhaseState,
  event: PhaseEvent,
  note?: string | null,
): PhaseState | null {
  if (event === "LAND" && !note?.trim()) return null;
  return EDGES[state][event] ?? null;
}

export function foldPhases(rows: PhaseTransition[]): Map<string, PhaseNode> {
  const nodes = new Map<string, PhaseNode>();
  for (const row of rows) {
    const current = nodes.get(row.nodeId);
    if (!current || row.seq > current.seq)
      nodes.set(row.nodeId, { state: row.to, seq: row.seq, note: row.note });
  }
  return nodes;
}

export function createContinuum(store: PhaseStore) {
  const nodes = async (graphId: string) => foldPhases(await store.read(graphId));

  /** Append one transition. False when refused or when another writer got there first. */
  async function send(
    graphId: string,
    nodeId: string,
    event: PhaseEvent,
    note: string | null = null,
  ): Promise<boolean> {
    const node = (await nodes(graphId)).get(nodeId);
    const from = node?.state ?? "proposed";
    const to = nextPhase(from, event, note);
    if (!to) return false;
    return store.append({
      graphId,
      nodeId,
      seq: (node?.seq ?? 0) + 1,
      from,
      to,
      event,
      note: note ? note.slice(0, 500) : null,
      at: new Date().toISOString(),
    });
  }

  /** Claim a node for work: proposed → ACTIVATE, held → RESUME. False if active or landed. */
  async function enter(graphId: string, nodeId: string): Promise<boolean> {
    const state = (await nodes(graphId)).get(nodeId)?.state ?? "proposed";
    if (state === "proposed") return send(graphId, nodeId, "ACTIVATE");
    if (state === "held") return send(graphId, nodeId, "RESUME");
    return false;
  }

  /** Hold a node from wherever it is short of landed; a never-started node is activated first. */
  async function hold(graphId: string, nodeId: string, reason: string): Promise<boolean> {
    const state = (await nodes(graphId)).get(nodeId)?.state ?? "proposed";
    if (state === "proposed") await send(graphId, nodeId, "ACTIVATE");
    return send(graphId, nodeId, "HOLD", reason);
  }

  async function holdActive(graphId: string, reason: string): Promise<void> {
    for (const [nodeId, node] of await nodes(graphId)) {
      if (node.state === "active") await send(graphId, nodeId, "HOLD", reason);
    }
  }

  /** Land every node held for `reason` — work that finished outside the holding process. */
  async function landHeld(graphId: string, reason: string, evidence: string): Promise<void> {
    for (const [nodeId, node] of await nodes(graphId)) {
      if (node.state !== "held" || node.note !== reason) continue;
      await send(graphId, nodeId, "RESUME");
      await send(graphId, nodeId, "LAND", evidence);
    }
  }

  return { nodes, send, enter, hold, holdActive, landHeld };
}

export type Continuum = ReturnType<typeof createContinuum>;
