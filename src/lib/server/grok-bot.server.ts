import { readAppSetting, writeAppSetting } from "@/lib/server/app-settings.server";
import { listApiKeyRows } from "@/lib/server/autonomy-auth.server";
import { CANONICAL_APP_ORIGIN, publishedMcpEndpoints } from "@/lib/app-hosts";
import {
  deriveGrokBotConnection,
  grokBotOperatorBrief,
  type GrokBotJson,
  type GrokBotSnapshot,
  type GrokBotWorkItem,
  type GrokBotWorkKind,
  type GrokBotWorkStatus,
} from "@/lib/grok-bot";
import {
  insertGrokBotWork,
  renewGrokBotLeases,
  selectGrokBotWork,
  transitionGrokBotWork,
  WORK_LEASE_MS,
} from "@/lib/server/grok-bot-store.server";

const CONFIG_KEY = "GROK_BOT_JSON";
/** Pre-table queue: one JSON array in app settings, imported once. */
const LEGACY_WORK_KEY = "GROK_BOT_WORK_JSON";

export type GrokBotConfig = {
  enabled: boolean;
  preferAsComputer: boolean;
  fallbackToDaytona: boolean;
  botName: string;
  pastedConnectorAt: string | null;
  lastHeartbeatAt: string | null;
};

const DEFAULT_CONFIG: GrokBotConfig = {
  enabled: true,
  preferAsComputer: false,
  fallbackToDaytona: true,
  botName: "ClippyOS Operator",
  pastedConnectorAt: null,
  lastHeartbeatAt: null,
};


function nowIso(): string {
  return new Date().toISOString();
}

function asJsonRecord(value: unknown): { [key: string]: GrokBotJson } {
  try {
    const parsed = JSON.parse(JSON.stringify(value ?? {})) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as { [key: string]: GrokBotJson };
  } catch {
    return {};
  }
}

export async function readGrokBotConfig(): Promise<GrokBotConfig> {
  const raw = await readAppSetting(CONFIG_KEY);
  if (!raw) return { ...DEFAULT_CONFIG };
  try {
    const parsed = JSON.parse(raw) as Partial<GrokBotConfig>;
    return {
      enabled: parsed.enabled !== false,
      preferAsComputer: parsed.preferAsComputer === true,
      fallbackToDaytona: parsed.fallbackToDaytona !== false,
      botName: typeof parsed.botName === "string" && parsed.botName.trim() ? parsed.botName.trim().slice(0, 80) : DEFAULT_CONFIG.botName,
      pastedConnectorAt: typeof parsed.pastedConnectorAt === "string" ? parsed.pastedConnectorAt : null,
      lastHeartbeatAt: typeof parsed.lastHeartbeatAt === "string" ? parsed.lastHeartbeatAt : null,
    };

  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export async function writeGrokBotConfig(patch: Partial<GrokBotConfig>): Promise<GrokBotConfig> {
  const current = await readGrokBotConfig();
  const next: GrokBotConfig = { ...current, ...patch };
  await writeAppSetting(CONFIG_KEY, JSON.stringify(next));
  return next;
}

function isGrokBotKeyName(name: string): boolean {
  const n = name.toLowerCase();
  return n.includes("grok bot") || n.includes("grok-bot") || n === "grokbot";
}

export async function grokBotKeyRow() {
  const keys = (await listApiKeyRows()).filter((row) => !row.revokedAt);
  return keys.find((row) => isGrokBotKeyName(row.name)) ?? null;
}

export async function grokBotIsConnected(): Promise<boolean> {
  const [config, key] = await Promise.all([readGrokBotConfig(), grokBotKeyRow()]);
  if (!config.enabled) return false;
  if (key) return true;
  try {
    const oauth = await import("@/lib/server/mcp-oauth.server");
    return oauth.hasActiveMcpOAuthGrant();
  } catch {
    return false;
  }
}

export async function grokBotShouldTakeComputer(): Promise<boolean> {
  const config = await readGrokBotConfig();
  if (!config.enabled || !config.preferAsComputer) return false;
  return grokBotIsConnected();
}

const OPEN_WORK: GrokBotWorkStatus[] = ["queued", "claimed", "held"];

export async function enqueueGrokBotWork(input: {
  kind: GrokBotWorkKind;
  title: string;
  brief: string;
  payload?: { [key: string]: GrokBotJson } | Record<string, unknown>;
}): Promise<GrokBotWorkItem> {
  await importLegacyWork();
  const item: GrokBotWorkItem = {
    id: crypto.randomUUID(),
    kind: input.kind,
    status: "queued",
    title: input.title.slice(0, 200),
    brief: input.brief.slice(0, 8000),
    payload: asJsonRecord(input.payload ?? {}),
    createdAt: nowIso(),
    claimedAt: null,
    completedAt: null,
    result: null,
    error: null,
  };
  await insertGrokBotWork(item);
  return item;
}

let legacyImported: Promise<void> | null = null;

function importLegacyWork(): Promise<void> {
  legacyImported ??= (async () => {
    const raw = await readAppSetting(LEGACY_WORK_KEY);
    if (!raw) return;
    let rows: GrokBotWorkItem[] = [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) rows = parsed as GrokBotWorkItem[];
    } catch {
      return;
    }
    for (const row of rows) await insertGrokBotWork(row);
  })().catch((error) => {
    legacyImported = null;
    throw error;
  });
  return legacyImported;
}

export async function listGrokBotWork(status?: GrokBotWorkStatus): Promise<GrokBotWorkItem[]> {
  await importLegacyWork();
  await reconcileGrokBotWork();
  return selectGrokBotWork({ statuses: status ? [status] : undefined, limit: 80 });
}

export async function claimGrokBotWork(id?: string): Promise<GrokBotWorkItem | null> {
  await importLegacyWork();
  await reconcileGrokBotWork();
  // An explicit id re-claims work already claimed (idempotent retry); anonymous claims take queued only.
  const from: GrokBotWorkStatus[] = id ? ["queued", "claimed"] : ["queued"];
  const candidates = await selectGrokBotWork({ id, statuses: from, limit: 10, oldest: true });
  for (const candidate of candidates) {
    const claimed = await transitionGrokBotWork(candidate.id, from, {
      status: "claimed",
      claimed_at: nowIso(),
      lease_until: new Date(Date.now() + WORK_LEASE_MS).toISOString(),
    });
    if (!claimed) continue;
    await writeGrokBotConfig({ lastHeartbeatAt: nowIso() });
    return claimed;
  }
  return null;
}

/** Claimed work whose bot went silent is held, and its run says so. */
export async function reconcileGrokBotWork(): Promise<number> {
  const expired = await selectGrokBotWork({ statuses: ["claimed"], leaseBefore: nowIso() });
  let held = 0;
  for (const item of expired) {
    const moved = await transitionGrokBotWork(item.id, ["claimed"], { status: "held" }, nowIso());
    if (!moved) continue;
    held += 1;
    const runId = typeof item.payload.runId === "string" ? item.payload.runId : null;
    if (!runId) continue;
    const agent = await import("@/lib/server/agent.server");
    await agent.patchAgentRun(
      runId,
      {
        status: "waiting_resource",
        errorCode: "GROK_BOT_STALE",
        summary: "The Grok Bot stopped responding. Resume to queue the run again.",
      },
      { from: ["waiting_resource"] },
    );
  }
  return held;
}

export async function completeGrokBotWork(input: {
  id: string;
  ok: boolean;
  result?: { [key: string]: GrokBotJson } | Record<string, unknown> | null;
  error?: string | null;
}): Promise<GrokBotWorkItem> {
  await importLegacyWork();
  const done = await transitionGrokBotWork(input.id, OPEN_WORK, {
    status: input.ok ? "succeeded" : "failed",
    completed_at: nowIso(),
    result_json: input.result ? JSON.stringify(asJsonRecord(input.result)) : null,
    error: input.ok ? null : (input.error ?? "GROK_BOT_FAILED").slice(0, 400),
  });
  if (!done) {
    // Terminal items are immutable: a repeated call returns the record and applies nothing.
    const [current] = await selectGrokBotWork({ id: input.id });
    if (!current) throw new Error("JOB_MISSING");
    if (current.status === "cancelled") throw new Error("JOB_CANCELLED");
    return current;
  }
  await writeGrokBotConfig({ lastHeartbeatAt: nowIso() });
  if (done.kind === "social_upload") {
    await applySocialUploadResult(done);
  }
  if (done.kind === "agent_run") {
    await applyAgentRunResult(done);
  }
  return done;
}

async function cancelOpenWork(id: string): Promise<boolean> {
  return Boolean(
    await transitionGrokBotWork(id, OPEN_WORK, { status: "cancelled", completed_at: nowIso() }),
  );
}

export async function cancelGrokBotWork(id: string): Promise<void> {
  await importLegacyWork();
  if (await cancelOpenWork(id)) return;
  if (!(await selectGrokBotWork({ id })).length) throw new Error("JOB_MISSING");
}

async function openWorkByPayload(key: string, value: string): Promise<GrokBotWorkItem[]> {
  await importLegacyWork();
  const rows = await selectGrokBotWork({ statuses: OPEN_WORK });
  return rows.filter((row) => row.payload[key] === value);
}

export async function hasGrokBotWork(key: string, value: string): Promise<boolean> {
  return (await openWorkByPayload(key, value)).length > 0;
}

/** RESUME for held bot work; false when nothing was held. */
export async function requeueHeldGrokBotWork(key: string, value: string): Promise<boolean> {
  let requeued = false;
  for (const row of await openWorkByPayload(key, value)) {
    if (row.status !== "held") continue;
    const moved = await transitionGrokBotWork(row.id, ["held"], {
      status: "queued",
      claimed_at: null,
      lease_until: null,
    });
    requeued ||= Boolean(moved);
  }
  return requeued;
}

export async function cancelGrokBotWorkByPayload(key: string, value: string): Promise<number> {
  let cancelled = 0;
  for (const row of await openWorkByPayload(key, value)) {
    if (await cancelOpenWork(row.id)) cancelled += 1;
  }
  return cancelled;
}


async function applySocialUploadResult(item: GrokBotWorkItem): Promise<void> {
  const jobId = typeof item.payload.jobId === "string" ? item.payload.jobId : null;
  if (!jobId) return;
  try {
    const social = await import("@/lib/server/social");
    const posts = await social.readSocialPosts();
    const related = posts.filter((row) => row.jobId === jobId);
    const results = Array.isArray(item.result?.posts) ? (item.result!.posts as Array<Record<string, unknown>>) : [];
    for (const post of related) {
      const hit = results.find((row) => row.platform === post.platform);
      const ok = item.status === "succeeded" && (!hit || hit.status !== "failed");
      const needsLogin = hit?.status === "needs_login" || item.error === "needs_login";
      await social.patchSocialPost(post.id, {
        status: needsLogin ? "needs_attention" : ok ? "succeeded" : "failed",
        rail: "BROWSER",
        source: "GROK_BOT",
        external_url: typeof hit?.externalUrl === "string" ? hit.externalUrl : post.externalUrl,
        attention_reason: needsLogin
          ? "Log into that app on the Grok Bot computer, then retry."
          : ok
            ? null
            : (typeof hit?.error === "string" ? hit.error : item.error),
      });
    }
    const remaining = (await social.readSocialPosts()).filter((row) => row.jobId === jobId);
    const allOk = remaining.every((row) => row.status === "succeeded");
    const anyAttention = remaining.some((row) => row.status === "needs_attention");
    await social.patchSocialJob(jobId, {
      status: anyAttention ? "needs_attention" : allOk && item.status === "succeeded" ? "succeeded" : "failed",
    });
  } catch {
    /* social tables may be empty in preview */
  }
}

async function applyAgentRunResult(item: GrokBotWorkItem): Promise<void> {
  const runId = typeof item.payload.runId === "string" ? item.payload.runId : null;
  if (!runId) return;
  try {
    const agent = await import("@/lib/server/agent.server");
    const ok = item.status === "succeeded";
    const applied = await agent.patchAgentRun(runId, {
      status: ok ? "succeeded" : "failed",
      errorCode: ok ? null : (item.error ?? "GROK_BOT_FAILED"),
      summary: ok ? "Finished on the Grok Bot computer." : item.error,
      finishedAt: item.completedAt,
    });
    if (applied && ok) {
      const { agentRunGraph, continuum } = await import("@/lib/server/continuum.server");
      await continuum.landHeld(agentRunGraph(runId), "GROK_BOT", `grok-work:${item.id}`);
    }
  } catch {
    /* */
  }
}

export async function heartbeatGrokBot(note?: string): Promise<{ ok: true; at: string; note: string | null }> {
  const at = nowIso();
  await writeGrokBotConfig({ lastHeartbeatAt: at });
  await renewGrokBotLeases(new Date(Date.now() + WORK_LEASE_MS).toISOString());
  return { ok: true, at, note: note?.slice(0, 280) ?? null };
}

export async function buildGrokBotSnapshot(): Promise<GrokBotSnapshot> {
  const endpoints = publishedMcpEndpoints();
  const mcpUrl = endpoints.canonical;
  const [config, key, work] = await Promise.all([readGrokBotConfig(), grokBotKeyRow(), listGrokBotWork()]);
  const queued = work.filter((row) => row.status === "queued").length;
  const claimed = work.filter((row) => row.status === "claimed").length;
  let hasOAuth = false;
  try {
    const oauth = await import("@/lib/server/mcp-oauth.server");
    hasOAuth = await oauth.hasActiveMcpOAuthGrant();
  } catch {
    hasOAuth = false;
  }
  return {
    enabled: config.enabled,
    preferAsComputer: config.preferAsComputer,
    fallbackToDaytona: config.fallbackToDaytona,
    botName: config.botName,
    connection: deriveGrokBotConnection({
      hasKey: Boolean(key),
      hasOAuth,
      pastedConnectorAt: config.pastedConnectorAt,
      lastHeartbeatAt: config.lastHeartbeatAt,
      claimed,
    }),
    hasKey: Boolean(key),
    hasOAuth,
    keyLast4: key?.last4 ?? null,
    keyLastUsedAt: key?.lastUsedAt ?? null,
    pastedConnectorAt: config.pastedConnectorAt,
    lastHeartbeatAt: config.lastHeartbeatAt,
    queued,
    claimed,
    work: work.slice(0, 20),
    mcpUrl,
    mcpAliasUrl: endpoints.alias,
    connectorsUrl: "https://grok.com/connectors",
    botAppUrl: "https://x.ai/bot",
    docsUrl: "https://docs.x.ai/grok-bot/overview",
  };
}

export function operatorBriefFor(_origin: string, botName: string): string {
  const endpoints = publishedMcpEndpoints();
  return grokBotOperatorBrief({
    origin: CANONICAL_APP_ORIGIN,
    mcpUrl: endpoints.canonical,
    mcpAliasUrl: endpoints.alias,
    botName,
  });
}
