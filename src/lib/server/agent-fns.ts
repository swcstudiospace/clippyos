import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { authMiddleware } from "@/lib/auth/middleware";
import { normalizePreset } from "@/lib/agent";

export const listAgentRunsFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }) => {
    if (!context.userId) throw new Error("Unauthorized");
    const { listAgentRuns } = await import("@/lib/server/agent.server");
    return listAgentRuns(40);
  });

export const getAgentRunFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator((id: unknown) => z.string().min(1).parse(id))
  .handler(async ({ context, data: id }) => {
    if (!context.userId) throw new Error("Unauthorized");
    const { getAgentRunDetail } = await import("@/lib/server/agent.server");
    let detail = await getAgentRunDetail(id);
    if (!detail) throw new Error("JOB_MISSING");
    // The open run is reconciled on poll, so a lost process shows up without waiting for cron.
    const { holdIfStale } = await import("@/lib/server/agent-loop.server");
    if (await holdIfStale(detail.run)) detail = (await getAgentRunDetail(id)) ?? detail;
    if (detail.run.status === "waiting_resource" && detail.run.errorCode === "MEDIA_FETCH") {
      // The Agent tab polls every ~1.2s while parked; each poll advances the background fetch.
      const job = import("@/lib/server/media-fetch-job.server")
        .then((mod) => mod.tickMediaFetchJob(id))
        .catch(() => "idle" as const);
      try {
        const { waitUntil } = await import("@vercel/functions");
        waitUntil(job);
      } catch {
        void job;
      }
    }
    return detail;
  });

export const startAgentRunFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z
      .object({
        goal: z.string().max(4000),
        preset: z.string().min(1),
        clientId: z.string().nullable().optional(),
        skillId: z.string().nullable().optional(),
        idempotencyKey: z.string().max(80).nullable().optional(),
        modelOverride: z.string().max(80).nullable().optional(),
        runner: z.enum(["local", "grok_bot"]).optional(),
        triggeredByTeamMemberId: z.string().min(1).max(80).nullable().optional(),
      })
      .parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!context.userId) throw new Error("Unauthorized");
    const { startAgentRun } = await import("@/lib/server/agent-loop.server");
    return startAgentRun({
      goal: data.goal,
      preset: normalizePreset(data.preset),
      clientId: data.clientId,
      skillId: data.skillId,
      createdBy: context.userId,
      idempotencyKey: data.idempotencyKey,
      modelOverride: data.modelOverride,
      runner: data.runner ?? "local",
      triggeredByTeamMemberId: data.triggeredByTeamMemberId ?? null,
    });
  });

export const cancelAgentRunFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((id: unknown) => z.string().min(1).parse(id))
  .handler(async ({ context, data: id }) => {
    if (!context.userId) throw new Error("Unauthorized");
    const { cancelAgentRun } = await import("@/lib/server/agent-loop.server");
    await cancelAgentRun(id);
    return { ok: true as const };
  });

export const resumeAgentRunFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((id: unknown) => z.string().min(1).parse(id))
  .handler(async ({ context, data: id }) => {
    if (!context.userId) throw new Error("Unauthorized");
    const { resumeAgentRun } = await import("@/lib/server/agent-loop.server");
    await resumeAgentRun(id, context.userId);
    return { ok: true as const };
  });

export const retryClipExportFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) =>
    z.object({ runId: z.string().min(1), projectId: z.string().min(1) }).parse(input),
  )
  .handler(async ({ context, data }) => {
    if (!context.userId) throw new Error("Unauthorized");
    const { getAgentRun, patchAgentRun } = await import("@/lib/server/agent.server");
    const run = await getAgentRun(data.runId);
    if (!run) throw new Error("RUN_MISSING");
    const clips = ((run.outputs?.libraryClips as unknown) ?? []) as {
      title: string;
      projectId: string;
      assetId: string | null;
      status: string;
      error: string | null;
    }[];
    const clip = clips.find((c) => c.projectId === data.projectId);
    if (!clip) throw new Error("CLIP_MISSING");
    const { exportClipToLibrary } = await import("@/lib/server/clip-export.server");
    const mf = (run.outputs?.mediaFetch as { url?: string } | undefined) ?? {};
    const result = await exportClipToLibrary({
      projectId: clip.projectId,
      title: clip.title,
      thumbnailUrl: null,
      actorId: context.userId,
      clientId: run.clientId ?? null,
      sourceUrl: mf.url ?? `crayo:project:${clip.projectId}`,
      tags: ["autoclip", "retry"],
    });
    const next = clips.map((c) =>
      c.projectId === clip.projectId
        ? { ...c, assetId: result.assetId, status: result.status, error: result.error }
        : c,
    );
    await patchAgentRun(run.id, {
      outputs: { ...(run.outputs ?? {}), libraryClips: next as never },
    });
    return { status: result.status, assetId: result.assetId, error: result.error };
  });
