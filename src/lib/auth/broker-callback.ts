/**
 * Keeps the broker redirect URI at `/api/auth/oauth2/callback/<providerId>`.
 *
 * Better Auth serves generic OAuth callbacks from `/callback/<providerId>`, but
 * the shared auth broker only accepts the `/oauth2/callback/*` path (registered
 * production URIs and the preview client's wildcard). This plugin advertises
 * that path as the `redirect_uri` and routes its requests to the core callback.
 *
 * Must be listed AFTER `genericOAuth`, whose `init` registers the providers.
 */
import type { BetterAuthPlugin } from "better-auth";

/** Account key for broker users: its userinfo identifies them by `sub`, not `id`. */
export function brokerAccountSubject({ profile }: { profile: Record<string, unknown> }): string {
  return String(profile.id ?? profile.sub ?? "");
}

export function brokerCallbackPath(providerIds: readonly string[]) {
  return {
    id: "broker-callback-path",
    init(ctx) {
      for (const provider of ctx.socialProviders) {
        if (providerIds.includes(provider.id)) {
          provider.callbackPath = `/oauth2/callback/${provider.id}`;
        }
      }
    },
    async onRequest(request, ctx) {
      const url = new URL(request.url);
      const basePath = new URL(ctx.baseURL).pathname.replace(/\/+$/, "");
      const legacy = `${basePath}/oauth2/callback/`;
      if (!url.pathname.startsWith(legacy)) return;
      if (!providerIds.includes(url.pathname.slice(legacy.length))) return;
      url.pathname = `${basePath}/callback/${url.pathname.slice(legacy.length)}`;
      return { request: new Request(url, request) };
    },
  } satisfies BetterAuthPlugin;
}
