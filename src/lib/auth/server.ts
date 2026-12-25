/**
 * Self-hosted Better Auth for THIS app (server-only).
 *
 * Pre-wired for live preview + deploy — do not rewrite this file. To enable
 * local email/password, flip the flag in `./email-password` only (see auth skill).
 *
 * The app runs its own Better Auth at `/api/auth/*`, so the session cookie stays
 * on this app's own origin. Sign-in federates to the shared **Grok auth broker**
 * (`GROK_AUTH_ISSUER`) via the `genericOAuth` plugin — the broker brokers the
 * upstream sign-in methods (Google, X, …) and holds their shared secrets; this
 * app only holds its own client id/secret and names the upstream it wants via
 * each provider's `idp` hint.
 *
 * Tri-mode:
 *   - Deployed: the deployer injects a per-app `GROK_AUTH_*` + `BETTER_AUTH_URL`
 *     + `DATABASE_URL`, so real federated auth is persisted in Postgres.
 *   - Sandbox live preview: no injection -> falls back to the shared **preview
 *     client** (`./preview`) and derives the preview's `https://*.grok-sandbox.com`
 *     origin from the request, so real sign-in works (no demo users). Sessions
 *     and identities persist in the embedded PGLite DB (same DB as app data);
 *     the process restart wipes both. Live-preview iframe clients use a bearer
 *     token (partitioned cookies) — see `client.ts`.
 *   - Off (`VITE_AUTH_ENABLED=false`, the shipped default): no providers;
 *     `requireUserId` resolves a dev user with no database configured, and
 *     throws fail-closed once `DATABASE_URL` is set (see `verify.server.ts`).
 *
 * NEVER import this from client code — it pulls in `pg` + the preview secret +
 * server-only Better Auth internals. The client uses `@/lib/auth/client`;
 * components read the user via `@/lib/auth/use-current-user`; server functions get
 * a verified id via `@/lib/auth/middleware`.
 */
import { preferTransactionPooler } from "@/lib/db-url";
import { betterAuth } from "better-auth";
import { bearer, genericOAuth } from "better-auth/plugins";
import { tanstackStartCookies } from "better-auth/tanstack-start";
import { getCookie } from "@tanstack/react-start/server";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";
import { ensureDbReady, getPglite } from "../db";
import { isAuthConfigured } from "./auth-configured";
import { emailAndPasswordEnabled } from "./email-password";
import { publicSignUpEnabled } from "./public-signup";
import { GROK_PROVIDERS } from "./providers";
import { pgliteDialect } from "./pglite-dialect";
import { brokerAccountSubject, brokerCallbackPath } from "./broker-callback";
import { GROK_ISSUER_DEFAULT, PREVIEW_ALLOWED_HOSTS } from "./preview";
import { resolveGrokBrokerClient } from "./broker-client";
import { resolveGoogleSocial, resolveTwitterSocial } from "./google-social";
import {
  CANONICAL_APP_ORIGIN,
  authFallbackBaseURL,
  collectAppOrigins,
  dynamicBaseAllowedHosts,
  oauthCallbackURL,
  socialCallbackURL,
} from "@/lib/app-hosts";

// Kick (and share) PGLite bootstrap as soon as the auth server module loads.
void ensureDbReady();

/**
 * Preview secret must outlive module reloads: PGLite (and its session rows) is
 * stored on `globalThis`, so an HMR re-eval of this file must NOT mint a new
 * signing secret or every existing session becomes invalid mid-dev. Process
 * restart clears both the secret and PGLite together.
 */
const globalAuthRef = globalThis as typeof globalThis & {
  __grokAuthPreviewSecret__?: string;
};
function previewAuthSecret(): string {
  globalAuthRef.__grokAuthPreviewSecret__ ??= randomBytes(32).toString("hex");
  return globalAuthRef.__grokAuthPreviewSecret__;
}

/** Read an env var, treating empty/whitespace as unset. */
const env = (key: string): string | undefined => {
  const value = process.env[key]?.trim();
  return value ? value : undefined;
};

// Explicit off-switch. The deployer sets `VITE_AUTH_ENABLED=true` when it
// provisions auth; set it to "false" to force auth off everywhere (dev user).
const authDisabled = env("VITE_AUTH_ENABLED") === "false";

// Broker federation creds. Grok Build injects a per-app client on publish.
// GitHub/Vercel exports must NOT fall back to grok_preview once DATABASE_URL
// is set — that client only allows *.grok-sandbox.com callbacks.
const grokIssuer = env("GROK_AUTH_ISSUER") ?? GROK_ISSUER_DEFAULT;
const brokerClient = resolveGrokBrokerClient();
const grokClientId = brokerClient.clientId;
const grokClientSecret = brokerClient.clientSecret;
const googleSocial = resolveGoogleSocial();
const twitterSocial = resolveTwitterSocial();

/** True when any sign-in method is active (real auth is enforced). */
export const authConfigured = isAuthConfigured({
  authDisabled,
  grokBroker: Boolean(grokClientId && grokClientSecret),
  googleSocial: Boolean(googleSocial),
  twitterSocial: Boolean(twitterSocial),
  emailPassword: emailAndPasswordEnabled,
});

// This app's own Better Auth origin. Per-request Host still wins when it is in
// allowedHosts (studio domain, grok.me alias, live preview). The Grok deployer
// injects BETTER_AUTH_URL as https://clippyos.grok.me — that must not become
// the OAuth redirect_uri fallback, or Google/X sign-in on os.swcstudio.space
// emits an invalid grok.me callback. Live preview keeps the shared preview
// client and a dynamic sandbox redirect_uri.
const explicitBaseURL = env("BETTER_AUTH_URL");
const fallbackBaseURL = authFallbackBaseURL();
const usingPreviewClient = brokerClient.usingPreviewClient;
// Explicit `string[]` (not a readonly tuple) — Better Auth's DynamicBaseURLConfig
// requires a mutable `allowedHosts: string[]`.
const previewAllowedHosts: string[] = [...PREVIEW_ALLOWED_HOSTS];
const allowedAuthHosts: string[] = [
  ...previewAllowedHosts,
  ...dynamicBaseAllowedHosts(),
];
const baseURL = {
  allowedHosts: allowedAuthHosts,
  protocol: "auto" as const,
  fallback: usingPreviewClient
    ? (explicitBaseURL ?? "http://localhost:8080")
    : fallbackBaseURL,
};

const trustedOrigins = (request?: Request) =>
  collectAppOrigins({ request, betterAuthUrl: explicitBaseURL });

const databaseUrl = preferTransactionPooler(env("DATABASE_URL") ?? "") || undefined;

// Static broker OAuth endpoints (skip OIDC discovery on every sign-in / callback).
// Discovery would cost an extra network hop to the broker before the popup can
// even redirect to Google/X — the live-preview popup felt stuck on the app for
// that whole round-trip. These paths match the broker's discovery document.
const issuerBase = grokIssuer.replace(/\/+$/, "");
const grokAuthorizationUrl = `${issuerBase}/api/auth/oauth2/authorize`;
const grokTokenUrl = `${issuerBase}/api/auth/oauth2/token`;
const grokUserInfoUrl = `${issuerBase}/api/auth/oauth2/userinfo`;

// Real Postgres when `DATABASE_URL` is set (deployed apps), else the app's
// embedded PGLite (preview) via a Kysely dialect — so Better Auth persists to the
// SAME DB as app data, including email/password users. Both use the Better Auth
// schema from `migrations/auth/0001_auth.sql`, copied into `migrations/` when
// the app turns sign-in on.
const database = databaseUrl
  ? // Same session-mode pooler as src/lib/db.ts — keep this pool small too (15-client cap).
    new Pool({
      connectionString: databaseUrl,
      max: 2,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 15_000,
      allowExitOnIdle: true,
    })
  : { dialect: pgliteDialect(() => getPglite()), type: "postgres" as const };

/** Session token cookie name — also read by the live-preview popup completion page. */
export const SESSION_TOKEN_COOKIE = "__Host-grok-auth.session_token";

// Built separately so the `betterAuth({...})` call stays easy to edit without
// breaking brackets (models often trip on the conditional plugin spread).
const grokOAuthPlugin = (!authDisabled && grokClientId && grokClientSecret)
  ? genericOAuth({
      config: GROK_PROVIDERS.map(({ providerId, idp }) => ({
        providerId,
        clientId: grokClientId as string,
        clientSecret: grokClientSecret as string,
        // Prefer static endpoints over `discoveryUrl` so initiating (and
        // completing) OAuth does not wait on a broker discovery fetch.
        authorizationUrl: grokAuthorizationUrl,
        tokenUrl: grokTokenUrl,
        userInfoUrl: grokUserInfoUrl,
        scopes: ["openid", "profile", "email"],
        accountSubject: brokerAccountSubject,
        // `prompt: "login"` forces the broker to re-authenticate against the
        // upstream on every sign-in instead of silently reusing an existing
        // broker session. Combined with the broker sending Google
        // `prompt=select_account`, the user always gets the account chooser
        // and can pick (or switch) which account to sign in with.
        disableSignUp: !publicSignUpEnabled,
        authorizationUrlParams: { idp, prompt: "login" },
        // production redirect_uri is https://os.swcstudio.space/api/auth/oauth2/callback/<provider>;
        // never clippyos.grok.me. Live preview (no DATABASE_URL) keeps dynamic sandbox URI.
        ...(databaseUrl
          ? { redirectURI: oauthCallbackURL(providerId, CANONICAL_APP_ORIGIN) }
          : {}),
      })),
    })
  : null;

export const auth = betterAuth({
  baseURL,
  // Deployed apps inject BETTER_AUTH_SECRET. Preview: process-stable secret on
  // globalThis so HMR doesn't invalidate PGLite-backed sessions (see above).
  secret: env("BETTER_AUTH_SECRET") ?? previewAuthSecret(),
  database,

  // CSRF / origin check for credentialed auth POSTs (email sign-up/sign-in, …).
  // See `trustedOrigins` construction above — must cover live preview hosts AND
  // local loopback variants, or clients get "Invalid origin".
  trustedOrigins,

  // Native Google on the canonical studio origin. Missing creds omit the
  // provider (same degrade as `authConfigured`) so boot still succeeds.
  socialProviders: {
    google: (!authDisabled && googleSocial)
      ? {
          clientId: googleSocial.clientId,
          clientSecret: googleSocial.clientSecret,
          disableSignUp: !publicSignUpEnabled,
          redirectURI: socialCallbackURL("google", CANONICAL_APP_ORIGIN),
        }
      : undefined,
    twitter: (!authDisabled && twitterSocial)
      ? {
          clientId: twitterSocial.clientId,
          clientSecret: twitterSocial.clientSecret,
          disableSignUp: !publicSignUpEnabled,
          redirectURI: socialCallbackURL("twitter", CANONICAL_APP_ORIGIN),
        }
      : undefined,
  },

  // Encrypt broker-issued OAuth tokens at rest, and treat the broker's upstreams
  // as trusted first-party identities. The broker owns identity and X emails are
  // synthetic/unverified, so WITHOUT this a login can fail with
  // `account_not_linked` (Better Auth refuses to attach an untrusted, unverified
  // identity to an existing user). Google and X carry DISTINCT emails, so this
  // never merges them into one user — they stay separate identities.
  account: {
    encryptOAuthTokens: true,
    accountLinking: {
      enabled: true,
      trustedProviders: [
        ...GROK_PROVIDERS.map((p) => p.providerId),
        ...(googleSocial ? ["google"] : []),
        ...(twitterSocial ? ["twitter"] : []),
      ],
      // X's synthetic email is never "verified", so don't gate linking on the
      // local user's email-verified state.
      requireLocalEmailVerified: false,
    },
  },

  // Cache the session in the short-lived signed `session_data` cookie so reads
  // (incl. the client's `/get-session`) skip the DB — this shrinks the "loading"
  // window and reduces auth flicker. See the `auth` skill for the full
  // flicker-prevention guidance (gate on `isPending`; SSR the session).
  session: { cookieCache: { enabled: true, maxAge: 300 } },

  // Local email/password — toggled only via `./email-password` (not a plugin).
  ...(!authDisabled && emailAndPasswordEnabled
    ? { emailAndPassword: { enabled: true, disableSignUp: !publicSignUpEnabled } }
    : {}),

  // `__Host-` prefixed cookies: the browser REFUSES any same-named cookie that
  // carries a `Domain` attribute, so a sibling `*.grok.me` app cannot "toss" a
  // `Domain=.grok.me` session cookie onto this app. `__Host-` requires Secure +
  // Path=/ + no Domain; Better Auth otherwise uses `__Secure-` (which permits
  // Domain), so we drop its auto prefix (`useSecureCookies: false`) and set
  // Secure + the names ourselves. (Browsers allow Secure cookies on
  // `http://localhost`, so local dev still works.)
  advanced: {
    useSecureCookies: false,
    defaultCookieAttributes: { secure: true, sameSite: "lax", path: "/" },
    cookies: {
      session_token: { name: SESSION_TOKEN_COOKIE },
      session_data: { name: "__Host-grok-auth.session_data" },
      account_data: { name: "__Host-grok-auth.account_data" },
      dont_remember: { name: "__Host-grok-auth.dont_remember" },
    },
  },

  plugins: [
    // One genericOAuth provider per upstream (when auth is on), all federating
    // to the broker with the SAME client and differing only by the `idp` hint.
    ...(grokOAuthPlugin
      ? [grokOAuthPlugin, brokerCallbackPath(GROK_PROVIDERS.map((p) => p.providerId))]
      : []),

    // Accept `Authorization: Bearer <session-token>` as an alternative to the
    // cookie. Needed for the LIVE PREVIEW: the app runs in an embedded iframe
    // where cookies are partitioned, so after popup sign-in it authenticates with
    // a bearer token instead (see `client.ts` / the `auth` skill). The hook only
    // fires when an Authorization header is present, so the cookie path
    // (deployed apps) is unaffected.
    bearer(),

    // Bridges Better Auth's Set-Cookie into TanStack Start responses. MUST be
    // last so it runs after every other plugin's hooks.
    tanstackStartCookies(),
  ],
});

export function readSessionToken(): string | null {
  return getCookie(SESSION_TOKEN_COOKIE) ?? null;
}

// Re-exported for convenience; the array lives in the dependency-free
// `providers.ts` so the client can import it too.
export { GROK_PROVIDERS } from "./providers";
