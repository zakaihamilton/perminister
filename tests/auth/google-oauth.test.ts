import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  class SignupPaused extends Error {}
  class LinkRequired extends Error {}
  return {
    SignupPaused,
    LinkRequired,
    cookieGet: vi.fn(),
    cookieDelete: vi.fn(),
    clientLookup: vi.fn(),
    signupOpen: vi.fn(),
    signIn: vi.fn(),
    createSession: vi.fn(),
    setSessionCookie: vi.fn(),
    verify: vi.fn(),
  };
});

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: mocks.cookieGet, delete: mocks.cookieDelete }),
}));
vi.mock("jose", () => ({ createRemoteJWKSet: () => ({}), jwtVerify: mocks.verify }));
vi.mock("../../src/lib/auth/consumer-oauth-client", () => ({
  getConsumerOAuthAuthorizationClient: mocks.clientLookup,
}));
vi.mock("../../src/lib/auth/self-service", () => ({
  consumerSignupStatus: mocks.signupOpen,
}));
vi.mock("../../src/lib/auth/oidc", () => ({
  getConfiguredOidcIssuer: () => "https://identity.example",
}));
vi.mock("../../src/lib/auth/service", () => ({
  ExternalIdentitySignupPausedError: mocks.SignupPaused,
  GoogleAccountLinkRequiredError: mocks.LinkRequired,
  signInWithGoogle: mocks.signIn,
  createSession: mocks.createSession,
  setSessionCookie: mocks.setSessionCookie,
}));

import { handleGoogleLoginCallback } from "../../src/lib/auth/google-oauth";

const clientId = "11111111-1111-4111-8111-111111111111";
const state = "s".repeat(43);
const nonce = "n".repeat(43);
const callback = "https://example-product.example/auth/perminister/callback";
const next = `/oauth/authorize?${new URLSearchParams({
  client_id: clientId,
  redirect_uri: callback,
  response_type: "code",
  state,
  nonce,
  scope: "openid profile email perminister_api",
  code_challenge: "c".repeat(43),
  code_challenge_method: "S256",
})}`;

function setLoginState(returnTo = next, startedAt?: number) {
  const value = Buffer.from(JSON.stringify({
    state,
    nonce,
    codeVerifier: "v".repeat(43),
    redirectUri: "https://identity.example/auth/google/callback",
    next: returnTo,
    invitationToken: "",
    startedAt,
  })).toString("base64url");
  mocks.cookieGet.mockReturnValue({ value });
}

function request(query: Record<string, string>) {
  return new Request(`https://identity.example/auth/google/callback?${new URLSearchParams(query)}`);
}

beforeEach(() => {
  vi.stubEnv("GOOGLE_CLIENT_ID", "google-client");
  vi.stubEnv("GOOGLE_CLIENT_SECRET", "secret");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true, json: async () => ({ id_token: "token" }),
  }));
  mocks.clientLookup.mockResolvedValue({
    oauthClientId: clientId,
    oauthClientType: "confidential",
    clientName: "Example product",
    profile: {
      consumerClientId: clientId,
      productId: "example-product",
      status: "active",
      selfRegistrationEnabled: true,
    },
    redirectUris: [callback],
    registrationScopes: null,
  });
  mocks.signupOpen.mockResolvedValue({ open: false });
  mocks.verify.mockResolvedValue({ payload: {
    sub: "google-sub", email: "user@example.com", email_verified: true, nonce,
  } });
  setLoginState();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("Google OAuth consumer return", () => {
  it("rejects a stale Google sign-in when fresh login was requested", async () => {
    const startedAt = Math.floor(Date.now() / 1000);
    setLoginState(`${next}&prompt=login`, startedAt);
    mocks.verify.mockResolvedValue({ payload: {
      sub: "google-sub", email: "user@example.com", email_verified: true, nonce, auth_time: startedAt - 3600,
    } });
    const response = await handleGoogleLoginCallback(request({ state, code: "code" }));
    const location = new URL(response.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("error")).toBe("fresh_login");
    expect(location.searchParams.get("next")).toBe(`${next}&prompt=login`);
    expect(mocks.signIn).not.toHaveBeenCalled();
    expect(mocks.createSession).not.toHaveBeenCalled();
  });

  it.each([
    ["link-required", new mocks.LinkRequired(), "google_link_required"],
    ["paused", new mocks.SignupPaused(), "google_signup_paused"],
  ])("returns %s errors to the registered client with state", async (_, error, description) => {
    mocks.signIn.mockRejectedValue(error);
    const response = await handleGoogleLoginCallback(request({ state, code: "code" }));
    const location = new URL(response.headers.get("location")!);
    expect(`${location.origin}${location.pathname}`).toBe(callback);
    expect(Object.fromEntries(location.searchParams)).toMatchObject({
      error: "access_denied", state, error_description: description,
      iss: "https://identity.example",
    });
    expect(mocks.signIn).toHaveBeenCalledWith(expect.objectContaining({ allowCreate: false }));
  });

  it("returns Google cancellation without exchanging a code", async () => {
    const response = await handleGoogleLoginCallback(request({ state, error: "access_denied" }));
    const location = new URL(response.headers.get("location")!);
    expect(location.searchParams.get("error_description")).toBe("google_cancelled");
    expect(location.searchParams.get("state")).toBe(state);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("allows existing sign-in when registration is paused", async () => {
    mocks.signIn.mockResolvedValue({ subjectId: "existing" });
    mocks.createSession.mockResolvedValue({ token: "session" });
    const response = await handleGoogleLoginCallback(request({ state, code: "code" }));
    expect(mocks.signIn).toHaveBeenCalledWith(expect.objectContaining({ allowCreate: false }));
    expect(mocks.setSessionCookie).toHaveBeenCalledWith("session");
    expect(response.headers.get("location")).toContain("/oauth/authorize?");
  });

  it("allows account creation when registration is open", async () => {
    mocks.signupOpen.mockResolvedValue({ open: true });
    mocks.signIn.mockResolvedValue({ subjectId: "new" });
    mocks.createSession.mockResolvedValue({ token: "session" });
    await handleGoogleLoginCallback(request({ state, code: "code" }));
    expect(mocks.signIn).toHaveBeenCalledWith(expect.objectContaining({ allowCreate: true }));
  });

  it("never redirects to an unregistered callback or creates an account for it", async () => {
    setLoginState(next.replace(encodeURIComponent(callback), encodeURIComponent("https://evil.example/cb")));
    const response = await handleGoogleLoginCallback(request({ state, error: "access_denied" }));
    expect(response.headers.get("location")).toContain("/login?error=google_request");
    expect(mocks.signIn).not.toHaveBeenCalled();
  });

  it("rejects invalid state before looking up the client", async () => {
    const response = await handleGoogleLoginCallback(request({ state: "wrong", code: "code" }));
    expect(response.headers.get("location")).toContain("/login?error=google_request");
    expect(mocks.clientLookup).not.toHaveBeenCalled();
  });
});
