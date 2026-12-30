import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/service", () => ({ createSession: vi.fn(), setSessionCookie: vi.fn() }));

import {
  createExternalOidcAuthorizationUrl,
  ExternalFreshAuthenticationRequiredError,
  extractVerifiedOidcIdentity,
  requestsFreshLogin,
} from "@/lib/auth/external-oidc-helpers";

const now = Math.floor(Date.now() / 1000);
const identity = { sub: "subject", email: "user@example.test", email_verified: true, nonce: "nonce" };
function extract(authTime: unknown, startedAt: number | null = now - 2) {
  return extractVerifiedOidcIdentity({ ...identity, auth_time: authTime }, "nonce", "client", "Invalid identity",
    { startedAt });
}

describe("external sign-in freshness", () => {
  it("requests reauthentication or a required authentication time from the provider", () => {
    const common = { authorizationEndpoint: "https://id.example/authorize", clientId: "client",
      redirectUri: "https://app.example/callback", state: "state", nonce: "nonce", codeVerifier: "verifier" };
    const oidc = new URL(createExternalOidcAuthorizationUrl({ ...common, prompt: "login", maxAge: 0 }));
    expect(oidc.searchParams.get("prompt")).toBe("login");
    expect(oidc.searchParams.get("max_age")).toBe("0");
    const google = new URL(createExternalOidcAuthorizationUrl({ ...common, prompt: "select_account", requireAuthTime: true }));
    expect(JSON.parse(google.searchParams.get("claims")!)).toEqual({ id_token: { auth_time: { essential: true } } });
    expect(requestsFreshLogin("/oauth/authorize?prompt=login")).toBe(true);
    expect(requestsFreshLogin("/oauth/authorize?prompt=select_account")).toBe(false);
  });

  it("accepts a signed recent authentication time and preserves it", () => {
    expect(extract(now)).toMatchObject({ authenticatedAt: new Date(now * 1000).toISOString() });
  });

  it.each([undefined, null, now - 61, now + 60, "123", 1.5])(
    "rejects missing, stale, future, or malformed auth_time %s", (time) => {
      expect(() => extract(time)).toThrow(ExternalFreshAuthenticationRequiredError);
    },
  );

  it("rejects a missing or expired request timestamp", () => {
    expect(() => extract(now, null)).toThrow(ExternalFreshAuthenticationRequiredError);
    expect(() => extract(now, now - 601)).toThrow(ExternalFreshAuthenticationRequiredError);
  });

  it("allows ordinary SSO without inventing an authentication time", () => {
    expect(extractVerifiedOidcIdentity(identity, "nonce", "client", "Invalid identity"))
      .not.toHaveProperty("authenticatedAt");
    expect(extractVerifiedOidcIdentity({ ...identity, auth_time: now - 3600 }, "nonce", "client", "Invalid identity"))
      .toMatchObject({ authenticatedAt: new Date((now - 3600) * 1000).toISOString() });
  });
});
