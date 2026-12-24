/**
 * Shared tool dispatcher for the Clipping Agent + MCP/API.
 */
import { sanitizeText } from "@/lib/sanitize";
import { toPublicMachineStatus } from "@/lib/social";
import { visionAnalyze, visionCompare } from "@/lib/server/vision.server";
import {
  computerAccessibilityFind,
  computerKeyboardKey,
  computerKeyboardType,
  computerListWindows,
  computerMouseClick,
  computerMouseDrag,
  computerMouseMove,
  computerMouseScroll,
  computerScreenshot,
  computerStart,
  computerStatus,
  computerStop,
} from "@/lib/server/computer-use.server";
import {
  browserGetPageSummary,
  browserOpenInstagramUpload,
  browserOpenTiktokUpload,
  browserOpenUrl,
  browserOpenXCompose,
  browserUploadFile,
  browserWaitForText,
} from "@/lib/server/browser-use.server";
import {
  clippingDistributeSocial,
  clippingGenerateIdeas,
  clippingGenerateThumbnail,
  clippingGenerateTitles,
  clippingMarkPublished,
  clippingObserveDesktop,
  clippingResearchChannel,
  clippingRunSkill,
  clippingSetStage,
  clippingGetProgress,
  clippingGuaranteeCheck,
  clippingVerifyUpload,
  clippingProposeSkill,
  clippingDashboardSnapshot,
} from "@/lib/server/clipping-tools.server";
import { checkCrayoLogin, runClippingProcedureSkill } from "@/lib/server/clipping.server";

export type ToolResult = {
  data: unknown;
  screenshotRef?: string | null;
  screenshotDataUrl?: string | null;
  needsLogin?: boolean;
  pause?: boolean;
  machineStopped?: boolean;
  waitingHuman?: boolean;
};

function str(payload: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = payload[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return "";
}

export async function executeAgentTool(input: {
  name: string;
  payload: Record<string, unknown>;
  actorId: string;
  /** Long tools (sandbox fetch, Crayo polls) report human-readable milestones here. */
  onProgress?: (message: string) => Promise<void> | void;
  /** Agent run id, when called from the agent loop — lets tools park the run in a background job. */
  runId?: string;
}): Promise<ToolResult> {
  const { name, payload, actorId } = input;
  switch (name) {
    case "vision.analyze": {
      const data = await visionAnalyze(payload);
      return { data };
    }
    case "vision.compare": {
      const data = await visionCompare({
        beforeUrl: payload.beforeUrl ?? payload.before,
        afterUrl: payload.afterUrl ?? payload.after,
        prompt: payload.prompt,
      });
      return { data };
    }
    case "computer.start":
      return { data: toPublicMachineStatus(await computerStart()) };
    case "computer.stop":
      return { data: toPublicMachineStatus(await computerStop()) };
    case "computer.screenshot": {
      const shot = await computerScreenshot();
      return {
        data: { screenshotRef: shot.screenshotRef, capturedAt: shot.capturedAt },
        screenshotRef: shot.screenshotRef,
        screenshotDataUrl: shot.dataUrl,
      };
    }
    case "computer.mouse_click":
      return { data: await computerMouseClick(payload) };
    case "computer.mouse_move":
    case "computer.move":
      return { data: await computerMouseMove(payload) };
    case "computer.mouse_drag":
    case "computer.drag":
      return { data: await computerMouseDrag(payload) };
    case "computer.scroll":
    case "computer.mouse_scroll":
      return { data: await computerMouseScroll(payload) };
    case "computer.keyboard_type":
    case "computer.keyboard.type":
      return { data: await computerKeyboardType({ text: payload.text ?? payload.value }) };
    case "computer.key":
    case "computer.hotkey":
    case "computer.keyboard_key":
      return { data: await computerKeyboardKey({ key: payload.key, keys: payload.keys }) };
    case "computer.accessibility_find":
      return { data: await computerAccessibilityFind(payload) };
    case "computer.list_windows":
      return { data: await computerListWindows() };
    case "computer.status": {
      const status = await computerStatus();
      return {
        data: status,
        machineStopped: status.state === "stopped" || status.state === "not_configured",
      };
    }
    case "browser.open_url":
      return { data: await browserOpenUrl(payload) };
    case "browser.wait_for_text":
      return { data: await browserWaitForText(payload) };
    case "browser.upload_file":
      return { data: await browserUploadFile(payload) };
    case "browser.get_page_summary":
      return { data: await browserGetPageSummary() };
    case "browser.open_instagram_upload":
      return { data: await browserOpenInstagramUpload() };
    case "browser.open_x_compose":
      return { data: await browserOpenXCompose() };
    case "browser.open_tiktok_upload":
      return { data: await browserOpenTiktokUpload() };
    case "clipping.research_channel": {
      const clientId = str(payload, "clientId", "id");
      if (!clientId) throw new Error("CLIENT_REQUIRED");
      return { data: await clippingResearchChannel(clientId) };
    }
    case "clipping.generate_ideas": {
      const clientId = str(payload, "clientId", "id");
      if (!clientId) throw new Error("CLIENT_REQUIRED");
      return { data: await clippingGenerateIdeas(clientId) };
    }
    case "clipping.generate_titles": {
      const clientId = str(payload, "clientId", "id");
      if (!clientId) throw new Error("CLIENT_REQUIRED");
      return { data: await clippingGenerateTitles(clientId) };
    }
    case "clipping.generate_thumbnail": {
      const clientId = str(payload, "clientId", "id");
      if (!clientId) throw new Error("CLIENT_REQUIRED");
      return {
        data: await clippingGenerateThumbnail({
          clientId,
          prompt: typeof payload.prompt === "string" ? payload.prompt : undefined,
          actorId,
        }),
      };
    }
    case "clipping.set_stage": {
      const clientId = str(payload, "clientId", "id");
      const stage = str(payload, "stage");
      if (!clientId) throw new Error("CLIENT_REQUIRED");
      if (!stage) throw new Error("VALIDATION");
      return {
        data: await clippingSetStage({
          clientId,
          stage,
          notes: typeof payload.notes === "string" ? payload.notes : undefined,
          actorId,
        }),
      };
    }
    case "clipping.mark_published": {
      const clientId = str(payload, "clientId", "id");
      if (!clientId) throw new Error("CLIENT_REQUIRED");
      return {
        data: await clippingMarkPublished({
          clientId,
          notes: typeof payload.notes === "string" ? payload.notes : undefined,
          actorId,
        }),
      };
    }
    case "clipping.distribute_social": {
      const clientId = str(payload, "clientId", "id");
      if (!clientId) throw new Error("CLIENT_REQUIRED");
      const platforms = Array.isArray(payload.platforms)
        ? payload.platforms.map(String)
        : undefined;
      return {
        data: await clippingDistributeSocial({
          clientId,
          platforms,
          caption: typeof payload.caption === "string" ? payload.caption : undefined,
          actorId,
          mediaAssetId: str(payload, "mediaAssetId", "assetId") || undefined,
        }),
      };
    }
    case "clipping.run_skill":
    case "skills.invoke": {
      const skillId = str(payload, "skillId", "id");
      if (!skillId) throw new Error("VALIDATION");
      const args =
        payload.arguments && typeof payload.arguments === "object"
          ? (payload.arguments as Record<string, unknown>)
          : payload.args && typeof payload.args === "object"
            ? (payload.args as Record<string, unknown>)
            : {};
      const result = await clippingRunSkill({ skillId, args, actorId });
      return { data: { taskId: result.taskId, run: result.run, skill: result.skill } };
    }
    case "clipping.observe_desktop": {
      const observed = await clippingObserveDesktop();
      const needsLogin = /log ?in|sign in|password/i.test(observed.description);
      return {
        data: { screenshotRef: observed.screenshotRef, description: observed.description },
        screenshotRef: observed.screenshotRef,
        screenshotDataUrl: observed.dataUrl,
        needsLogin,
        pause: needsLogin,
      };
    }
    case "clipping.get_progress":
    case "get_client_progress": {
      const clientId = str(payload, "clientId", "id");
      if (!clientId) throw new Error("CLIENT_REQUIRED");
      return { data: await clippingGetProgress(clientId) };
    }
    case "clipping.guarantee_check": {
      const clientId = str(payload, "clientId", "id");
      if (!clientId) throw new Error("CLIENT_REQUIRED");
      return { data: await clippingGuaranteeCheck(clientId) };
    }
    case "clipping.verify_upload": {
      const jobId = str(payload, "jobId", "id");
      if (!jobId) throw new Error("VALIDATION");
      const verified = await clippingVerifyUpload(jobId);
      return {
        data: verified,
        screenshotRef: verified.screenshotRef,
        screenshotDataUrl: verified.dataUrl,
        needsLogin: verified.needsLogin,
        machineStopped: verified.machineStopped,
      };
    }
    case "clipping.propose_skill":
      return {
        data: await clippingProposeSkill({
          agentRunId: str(payload, "agentRunId", "runId") || null,
          actorId,
        }),
      };
    case "clipping.check_crayo_login": {
      const data = await checkCrayoLogin();
      return { data, needsLogin: data.state === "login_wall", pause: data.state === "login_wall" };
    }
    case "clipping.run_browser_procedure": {
      // Leash: only stored skill procedures replay — never inline steps.
      const skillSlug = str(payload, "skillSlug", "slug");
      if (!skillSlug) throw new Error("VALIDATION");
      return { data: await runClippingProcedureSkill({ slug: skillSlug, actorId }) };
    }
    case "get_dashboard_snapshot":
    case "list_at_risk_clients":
      return { data: await clippingDashboardSnapshot() };
    case "get_analytics_snapshot": {
      const clientId = str(payload, "clientId", "id");
      if (!clientId) throw new Error("CLIENT_REQUIRED");
      const { readSnapshots } = await import("@/lib/server/analytics");
      const rows = (await readSnapshots())
        .filter((row) => row.clientId === clientId)
        .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
        .slice(0, 14)
        .map((row) => ({
          date: row.date,
          views: row.views,
          subscribers: row.subscribers,
          watchHours: row.watchHours,
          impressionsCtr: row.impressionsCtr,
        }));
      return {
        data: { clientId, snapshots: rows, note: "Public snapshots only. Never invented." },
      };
    }
    case "analytics.refresh_post_performance": {
      const fetch = await import("@/lib/server/performance-fetch.server");
      if (payload.sweep === true || !str(payload, "socialPostId")) {
        const due = await fetch.sweepDuePerformanceFetches(12);
        const stale = await fetch.sweepStalePublishedPosts();
        const { distillWinnersToProposals } =
          await import("@/lib/server/knowledge-proposals.server");
        const distilled = await distillWinnersToProposals(actorId, 3).catch(() => 0);
        return { data: { due, stale, distilled } };
      }
      const result = await fetch.refreshPostById(str(payload, "socialPostId"), actorId);
      if (!result.ok) throw new Error(result.reason ?? "METRICS_UNAVAILABLE");
      return { data: { ok: true } };
    }
    case "analytics.list_winners": {
      const { listWinners } = await import("@/lib/server/performance.server");
      const winners = await listWinners({
        clientId: str(payload, "clientId") || undefined,
        platform: (str(payload, "platform") || undefined) as
          "X" | "TIKTOK" | "INSTAGRAM" | "YOUTUBE" | "OTHER" | undefined,
      });
      return {
        data: {
          winners: winners.map((row) => ({
            id: row.id,
            platform: row.platform,
            score: row.score,
            verdict: row.verdict,
            views: row.metrics.views,
            engagementRate: row.engagementRate,
            clientId: row.clientId,
            mediaAssetId: row.mediaAssetId,
            window: row.window,
          })),
        },
      };
    }
    case "knowledge.list_proposals": {
      const { listKnowledgeProposals } = await import("@/lib/server/knowledge-proposals.server");
      const items = await listKnowledgeProposals({
        status: (str(payload, "status") || undefined) as
          "PENDING_REVIEW" | "APPROVED" | "REJECTED" | "MERGED" | undefined,
        clientId: str(payload, "clientId") || undefined,
      });
      return {
        data: {
          items: items.map((row) => ({
            id: row.id,
            status: row.status,
            suggestedScope: row.suggestedScope,
            learnedPrincipleDraft: row.learnedPrincipleDraft,
            confidence: row.confidence,
            clientId: row.clientId,
          })),
        },
      };
    }
    case "knowledge.decide_proposal": {
      const id = str(payload, "id");
      const decision = str(payload, "decision").toUpperCase();
      if (!id || (decision !== "APPROVED" && decision !== "REJECTED"))
        throw new Error("VALIDATION");
      const { decideProposal } = await import("@/lib/server/knowledge-proposals.server");
      const row = await decideProposal({
        id,
        decision: decision as "APPROVED" | "REJECTED",
        actorId,
        note: str(payload, "note") || null,
      });
      return { data: { id: row.id, status: row.status, mergedEntryId: row.mergedEntryId } };
    }
    case "linear.get_status": {
      const { getLinearStatusForHermes } = await import("@/lib/server/linear.server");
      return { data: await getLinearStatusForHermes() };
    }
    case "linear.create_issue": {
      const title = str(payload, "title");
      if (title.length < 3) throw new Error("VALIDATION");
      const { createLinearIssue } = await import("@/lib/server/linear.server");
      const { isLinearEntityType } = await import("@/lib/linear");
      const linkRaw =
        payload.linkTo && typeof payload.linkTo === "object"
          ? (payload.linkTo as { type?: string; id?: string })
          : null;
      return {
        data: await createLinearIssue({
          title,
          description: str(payload, "description") || null,
          state: str(payload, "state") || "backlog",
          labels: Array.isArray(payload.labels) ? payload.labels.map(String) : [],
          actorId,
          linkTo:
            linkRaw && isLinearEntityType(linkRaw.type) && linkRaw.id
              ? { type: linkRaw.type, id: String(linkRaw.id) }
              : null,
        }),
      };
    }
    case "linear.update_issue": {
      const { updateLinearIssue } = await import("@/lib/server/linear.server");
      const { isLinearEntityType } = await import("@/lib/linear");
      const linkRaw =
        payload.linkTo && typeof payload.linkTo === "object"
          ? (payload.linkTo as { type?: string; id?: string })
          : null;
      return {
        data: await updateLinearIssue({
          issueId: str(payload, "issueId", "id") || undefined,
          state: str(payload, "state") || null,
          comment: str(payload, "comment") || null,
          actorId,
          linkTo:
            linkRaw && isLinearEntityType(linkRaw.type) && linkRaw.id
              ? { type: linkRaw.type, id: String(linkRaw.id) }
              : null,
        }),
      };
    }
    case "linear.find_issues": {
      const { findLinearIssues } = await import("@/lib/server/linear.server");
      return { data: { items: await findLinearIssues(str(payload, "term", "text", "query")) } };
    }
    case "social.get_machine_status": {
      const { getSocialMachineStatus } = await import("@/lib/server/daytona.server");
      const status = toPublicMachineStatus(await getSocialMachineStatus());
      return {
        data: status,
        machineStopped: status.state === "stopped" || status.state === "not_configured",
      };
    }
    case "social.get_upload_job": {
      const { handleSocialAction } = await import("@/lib/server/social-ops.server");
      const id = str(payload, "id", "jobId");
      if (!id) throw new Error("VALIDATION");
      return { data: await handleSocialAction("social.get_upload_job", { id }, actorId) };
    }
    case "social.list_platforms": {
      const { handleSocialAction } = await import("@/lib/server/social-ops.server");
      return { data: await handleSocialAction("social.list_platforms", payload, actorId) };
    }
    case "clipping.finish":
      return {
        data: { summary: sanitizeText(str(payload, "summary", "text")).slice(0, 2000) },
        pause: true,
      };
    default: {
      if (name.startsWith("library.")) {
        const { handleLibraryAction } = await import("@/lib/server/library-tools.server");
        return { data: await handleLibraryAction(name, payload, actorId) };
      }
      if (name.startsWith("crayo.")) {
        const { handleCrayoAction } = await import("@/lib/server/crayo-tools.server");
        const data = await handleCrayoAction(name, payload, actorId, input.onProgress, input.runId);
        if (data === undefined) throw new Error("UNKNOWN_ACTION");
        return { data };
      }
      if (name.startsWith("stream.") || name.startsWith("bridge.")) {
        const { handleStreamAction } = await import("@/lib/server/stream-tools.server");
        const data = await handleStreamAction(name, payload, actorId);
        if (data === undefined) throw new Error("UNKNOWN_ACTION");
        return { data };
      }
      throw new Error("UNKNOWN_ACTION");
    }
  }
}
