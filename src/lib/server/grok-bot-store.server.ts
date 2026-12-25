/** Rows of the Grok Bot work queue: Supabase when configured, else the local SQL backend. */
import type { GrokBotJson, GrokBotWorkItem, GrokBotWorkStatus } from "@/lib/grok-bot";
import { getAgencyAdmin, localSql } from "@/lib/server/agency-db.server";
import { isMissingTable } from "@/lib/server/mappers";

/** A claimed item with no bot heartbeat for this long is held. */
export const WORK_LEASE_MS = 30 * 60_000;

type Row = Record<string, unknown>;

function json(raw: unknown): { [key: string]: GrokBotJson } | null {
  if (typeof raw !== "string") return null;
  try {
    return JSON.parse(raw) as { [key: string]: GrokBotJson };
  } catch {
    return null;
  }
}

const iso = (value: unknown) => (value ? new Date(value as string).toISOString() : null);

function mapItem(row: Row): GrokBotWorkItem {
  return {
    id: String(row.id),
    kind: row.kind as GrokBotWorkItem["kind"],
    status: row.status as GrokBotWorkStatus,
    title: String(row.title),
    brief: String(row.brief),
    payload: json(row.payload_json) ?? {},
    createdAt: iso(row.created_at) ?? "",
    claimedAt: iso(row.claimed_at),
    completedAt: iso(row.completed_at),
    result: json(row.result_json),
    error: row.error ? String(row.error) : null,
  };
}

/** Insert once; an existing id is left as it is. */
export async function insertGrokBotWork(item: GrokBotWorkItem): Promise<void> {
  const row = {
    id: item.id,
    kind: item.kind,
    status: item.status,
    title: item.title,
    brief: item.brief,
    payload_json: JSON.stringify(item.payload ?? {}),
    result_json: item.result ? JSON.stringify(item.result) : null,
    error: item.error,
    created_at: item.createdAt,
    claimed_at: item.claimedAt,
    // Only imported claims arrive already claimed; their lease runs from the original claim.
    lease_until:
      item.status === "claimed"
        ? new Date(Date.parse(item.claimedAt ?? item.createdAt) + WORK_LEASE_MS).toISOString()
        : null,
    completed_at: item.completedAt,
  };
  const admin = await getAgencyAdmin();
  if (admin) {
    const { error } = await admin
      .from("grok_bot_work")
      .upsert(row, { onConflict: "id", ignoreDuplicates: true });
    if (!error) return;
    if (!isMissingTable(error)) throw new Error("DATA_UNAVAILABLE");
  }
  const sql = await localSql();
  await sql.query(
    `insert into grok_bot_work (${Object.keys(row).join(", ")})
     values (${Object.keys(row)
       .map((_, i) => `$${i + 1}`)
       .join(", ")})
     on conflict (id) do nothing`,
    Object.values(row),
  );
}

export async function selectGrokBotWork(filter: {
  id?: string;
  statuses?: GrokBotWorkStatus[];
  leaseBefore?: string;
  limit?: number;
  oldest?: boolean;
}): Promise<GrokBotWorkItem[]> {
  const admin = await getAgencyAdmin();
  if (admin) {
    let query = admin
      .from("grok_bot_work")
      .select("*")
      .order("created_at", { ascending: Boolean(filter.oldest) });
    if (filter.id) query = query.eq("id", filter.id);
    if (filter.statuses) query = query.in("status", filter.statuses);
    if (filter.leaseBefore) query = query.lt("lease_until", filter.leaseBefore);
    if (filter.limit) query = query.limit(filter.limit);
    const { data, error } = await query;
    if (!error) return (data ?? []).map((row) => mapItem(row as Row));
    if (!isMissingTable(error)) throw new Error("DATA_UNAVAILABLE");
  }
  const sql = await localSql();
  const params: unknown[] = [];
  const bind = (value: unknown) => `$${params.push(value)}`;
  const where: string[] = [];
  if (filter.id) where.push(`id = ${bind(filter.id)}`);
  if (filter.statuses) where.push(`status in (${filter.statuses.map(bind).join(", ")})`);
  if (filter.leaseBefore) where.push(`lease_until < ${bind(filter.leaseBefore)}`);
  const rows = await sql.query<Row>(
    `select * from grok_bot_work${where.length ? ` where ${where.join(" and ")}` : ""}
     order by created_at ${filter.oldest ? "asc" : "desc"}${filter.limit ? ` limit ${bind(filter.limit)}` : ""}`,
    params,
  );
  return rows.map(mapItem);
}

/** Compare-and-set on status (and lease expiry); null when the row has already moved on. */
export async function transitionGrokBotWork(
  id: string,
  from: GrokBotWorkStatus[],
  patch: Row,
  leaseBefore?: string,
): Promise<GrokBotWorkItem | null> {
  const admin = await getAgencyAdmin();
  if (admin) {
    let query = admin.from("grok_bot_work").update(patch).eq("id", id).in("status", from);
    if (leaseBefore) query = query.lt("lease_until", leaseBefore);
    const { data, error } = await query.select("*");
    if (!error) return data?.[0] ? mapItem(data[0] as Row) : null;
    if (!isMissingTable(error)) throw new Error("DATA_UNAVAILABLE");
  }
  const sql = await localSql();
  const params: unknown[] = [id];
  const bind = (value: unknown) => `$${params.push(value)}`;
  const sets = Object.entries(patch).map(([key, value]) => `${key} = ${bind(value)}`);
  const where = ["id = $1", `status in (${from.map(bind).join(", ")})`];
  if (leaseBefore) where.push(`lease_until < ${bind(leaseBefore)}`);
  const rows = await sql.query<Row>(
    `update grok_bot_work set ${sets.join(", ")} where ${where.join(" and ")} returning *`,
    params,
  );
  return rows[0] ? mapItem(rows[0]) : null;
}

export async function renewGrokBotLeases(until: string): Promise<void> {
  const admin = await getAgencyAdmin();
  if (admin) {
    const { error } = await admin
      .from("grok_bot_work")
      .update({ lease_until: until })
      .eq("status", "claimed");
    if (!error) return;
    if (!isMissingTable(error)) throw new Error("DATA_UNAVAILABLE");
  }
  const sql = await localSql();
  await sql.query("update grok_bot_work set lease_until = $1 where status = 'claimed'", [until]);
}
