/** Stored phase transitions: Supabase when configured, else the local SQL backend. */
import { createContinuum, type PhaseStore, type PhaseTransition } from "@/lib/continuum";
import { getAgencyAdmin, localSql } from "@/lib/server/agency-db.server";
import { isMissingTable, isUniqueViolation } from "@/lib/server/mappers";

function mapRow(row: Record<string, unknown>): PhaseTransition {
  return {
    graphId: String(row.graph_id),
    nodeId: String(row.node_id),
    seq: Number(row.seq),
    from: row.from_state as PhaseTransition["from"],
    to: row.to_state as PhaseTransition["to"],
    event: row.event as PhaseTransition["event"],
    note: row.note ? String(row.note) : null,
    at: String(row.at),
  };
}

const store: PhaseStore = {
  async read(graphId) {
    const admin = await getAgencyAdmin();
    if (admin) {
      const { data, error } = await admin
        .from("continuum_transitions")
        .select("*")
        .eq("graph_id", graphId)
        .order("seq", { ascending: true });
      if (!error) return (data ?? []).map((row) => mapRow(row as Record<string, unknown>));
      if (!isMissingTable(error)) throw new Error("DATA_UNAVAILABLE");
    }
    const sql = await localSql();
    const rows = await sql.query<Record<string, unknown>>(
      "select * from continuum_transitions where graph_id = $1 order by seq asc",
      [graphId],
    );
    return rows.map(mapRow);
  },
  async append(row) {
    const record = {
      graph_id: row.graphId,
      node_id: row.nodeId,
      seq: row.seq,
      from_state: row.from,
      to_state: row.to,
      event: row.event,
      note: row.note,
      at: row.at,
    };
    const admin = await getAgencyAdmin();
    if (admin) {
      const { error } = await admin.from("continuum_transitions").insert(record);
      if (!error) return true;
      if (isUniqueViolation(error)) return false;
      if (!isMissingTable(error)) throw new Error("DATA_UNAVAILABLE");
    }
    const sql = await localSql();
    const columns = Object.keys(record);
    const rows = await sql.query(
      `insert into continuum_transitions (${columns.join(", ")})
       values (${columns.map((_, i) => `$${i + 1}`).join(", ")})
       on conflict do nothing returning seq`,
      Object.values(record),
    );
    return rows.length > 0;
  },
};

export const continuum = createContinuum(store);

export function agentRunGraph(runId: string): string {
  return `agent-run:${runId}`;
}
