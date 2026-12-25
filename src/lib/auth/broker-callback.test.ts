import assert from "node:assert/strict";
import { test } from "node:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { genericOAuth } from "better-auth/plugins";
import { brokerAccountSubject, brokerCallbackPath } from "./broker-callback.ts";

const APP = "http://app.test";
const BROKER = "http://broker.test";

test("broker sign-in uses /oauth2/callback and keys the account by `sub`", async (t) => {
  let tokenRedirectUri: string | null = null;
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url === `${BROKER}/token`) {
      tokenRedirectUri = new URLSearchParams(await request.text()).get("redirect_uri");
      return Response.json({ access_token: "access", token_type: "Bearer" });
    }
    assert.equal(request.url, `${BROKER}/userinfo`);
    return Response.json({ sub: "broker-user-1", email: "a@example.test", name: "A" });
  });
  const db = { user: [], session: [], account: [] as Record<string, unknown>[], verification: [] };
  const auth = betterAuth({
    baseURL: APP,
    secret: "broker-callback-test-secret-0123456789",
    database: memoryAdapter(db),
    plugins: [
      genericOAuth({
        config: [
          {
            providerId: "grok-google",
            clientId: "client",
            clientSecret: "secret",
            authorizationUrl: `${BROKER}/authorize`,
            tokenUrl: `${BROKER}/token`,
            userInfoUrl: `${BROKER}/userinfo`,
            accountSubject: brokerAccountSubject,
          },
        ],
      }),
      brokerCallbackPath(["grok-google"]),
    ],
  });

  const start = await auth.api.signInSocial({
    body: { provider: "grok-google", callbackURL: "/done", disableRedirect: true },
    asResponse: true,
  });
  const authorize = new URL(((await start.json()) as { url: string }).url);
  const redirectUri = `${APP}/api/auth/oauth2/callback/grok-google`;
  assert.equal(authorize.searchParams.get("redirect_uri"), redirectUri);

  const state = authorize.searchParams.get("state") ?? "";
  const callback = await auth.handler(
    new Request(`${redirectUri}?code=abc&state=${encodeURIComponent(state)}`, {
      headers: { cookie: start.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ") },
    }),
  );
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get("location"), "/done");
  assert.equal(tokenRedirectUri, redirectUri);
  assert.equal(db.account[0]?.accountId, "broker-user-1");
});
