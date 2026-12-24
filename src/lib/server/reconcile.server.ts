/**
 * The reconcile registry run by /api/cron/ops. Each handler is bounded and safe to repeat; a
 * handler that fails is reported by name and does not stop the others.
 */
type Reconciler = { name: string; run(): Promise<number> };

export const RECONCILERS: readonly Reconciler[] = [
  {
    name: "linearSwept",
    run: async () => (await import("@/lib/server/linear.server")).sweepLinearQueue(8),
  },
  {
    name: "agentRunsHeld",
    run: async () => (await import("@/lib/server/agent-loop.server")).reconcileAgentRuns(),
  },
  {
    name: "grokBotWorkHeld",
    run: async () => (await import("@/lib/server/grok-bot.server")).reconcileGrokBotWork(),
  },
  {
    name: "mediaFetchTicked",
    run: async () =>
      (await import("@/lib/server/media-fetch-job.server")).tickPendingMediaFetchJobs(5),
  },
  {
    name: "mediaFetchSandboxesReaped",
    run: async () =>
      (await import("@/lib/server/media-fetch-job.server")).reapStaleMediaFetchSandboxes(),
  },
];

export async function runReconcilers(
  reconcilers: readonly Reconciler[] = RECONCILERS,
): Promise<{ counts: Record<string, number>; failed: string[] }> {
  const counts: Record<string, number> = {};
  const failed: string[] = [];
  for (const { name, run } of reconcilers) {
    try {
      counts[name] = await run();
    } catch (error) {
      counts[name] = 0;
      failed.push(name);
      console.error("[reconcile]", name, error);
    }
  }
  return { counts, failed };
}
