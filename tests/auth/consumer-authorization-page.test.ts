import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  redirect: vi.fn((destination: string) => {
    throw new Error(`redirect:${destination}`);
  }),
  createConsumerAuthorizationCode: vi.fn(),
  getOAuthAuthorizationClient: vi.fn(),
  getCurrentSession: vi.fn(),
  getClientSecurityPolicy: vi.fn(),
  ConsumerProductAccessDeniedError: class extends Error {},
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/security/mfa", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/security/mfa")>()),
  getClientSecurityPolicy: mocks.getClientSecurityPolicy,
  getMfaProof: async () => null,
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/auth/service", () => ({
  ConsumerProductAccessDeniedError: mocks.ConsumerProductAccessDeniedError,
  createConsumerAuthorizationCode: mocks.createConsumerAuthorizationCode,
  getOAuthAuthorizationClient: mocks.getOAuthAuthorizationClient,
  getCurrentSession: mocks.getCurrentSession,
}));
vi.mock("@/components/authorization-view", () => ({
  AuthorizationView: (props: unknown) => props,
}));

import ConsumerAuthorizationPage from "@/app/oauth/authorize/page";

const clientId = "11111111-1111-4111-8111-111111111111";
const subjectId = "22222222-2222-4222-8222-222222222222";
const state = "s".repeat(43);
const nonce = "n".repeat(43);
const challenge = "c".repeat(43);
const redirectUri = "https://postparticle.example/auth/perminister/callback";
const client = {
  consumerClientId: clientId,
  productId: "postparticle",
  appName: "PostParticle",
  appOrigin: "https://postparticle.example",
  status: "active",
};

function oauthAuthorizationClient(profile = client) {
  return {
    oauthClientId: profile.consumerClientId,
    oauthClientType: "confidential" as const,
    clientName: profile.appName,
    profile,
    redirectUris: [new URL("/auth/perminister/callback", profile.appOrigin).toString()],
    registrationScopes: null,
  };
}

function request(prompt?: string) {
  return {
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    state,
    nonce,
    scope: "openid profile email perminister_api",
    code_challenge: challenge,
    code_challenge_method: "S256",
    ...(prompt ? { prompt } : {}),
  };
}

describe("consumer authorization page", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOAuthAuthorizationClient.mockResolvedValue(oauthAuthorizationClient(client));
    mocks.getCurrentSession.mockResolvedValue({ subject: { subjectId }, session: { sessionId: "browser-session" } });
    mocks.createConsumerAuthorizationCode.mockResolvedValue("issued-code");
    mocks.getClientSecurityPolicy.mockResolvedValue({ requireMfa: false, sensitiveActions: [], freshSeconds: 300, onboarding: "manual" });
  });

  afterEach(() => vi.unstubAllEnvs());

  it("issues the authorization code and shows progress before returning to the registered callback", async () => {
    const result = await ConsumerAuthorizationPage({ searchParams: Promise.resolve(request()) });
    expect(result).toMatchObject({ props: { destination: `${redirectUri}?code=issued-code&state=${state}` } });

    expect(mocks.createConsumerAuthorizationCode).toHaveBeenCalledWith(
      subjectId,
      clientId,
      challenge,
      nonce,
      redirectUri,
      "openid profile email perminister_api",
      null,
      clientId,
      null,
    );
  });

  it("passes the original primary authentication time into the authorization code", async () => {
    const authenticatedAt = "2025-01-01T12:00:00.000Z";
    mocks.getCurrentSession.mockResolvedValue({ subject: { subjectId }, session: {
      sessionId: "browser-session", authenticatedAt,
    } });
    await ConsumerAuthorizationPage({ searchParams: Promise.resolve(request()) });
    expect(mocks.createConsumerAuthorizationCode).toHaveBeenCalledWith(
      subjectId, clientId, challenge, nonce, redirectUri, "openid profile email perminister_api",
      null, clientId, null, authenticatedAt,
    );
  });

  it("shows progress before returning an access denial to the registered callback", async () => {
    mocks.createConsumerAuthorizationCode.mockRejectedValue(new mocks.ConsumerProductAccessDeniedError());
    const result = await ConsumerAuthorizationPage({ searchParams: Promise.resolve(request()) });
    expect(result).toMatchObject({ props: { destination: expect.stringContaining("error=access_denied") } });
  });

  it("sends an unauthenticated request through Perminister login first", async () => {
    mocks.getCurrentSession.mockResolvedValue(null);

    await expect(
      ConsumerAuthorizationPage({ searchParams: Promise.resolve(request()) }),
    ).rejects.toThrow(/^redirect:\/login\?next=/);
    expect(mocks.createConsumerAuthorizationCode).not.toHaveBeenCalled();
  });

  it("preserves prompt=login by requiring a fresh Perminister sign-in", async () => {
    await expect(
      ConsumerAuthorizationPage({ searchParams: Promise.resolve(request("login")) }),
    ).rejects.toThrow(/^redirect:\/login\?next=/);
    expect(mocks.createConsumerAuthorizationCode).not.toHaveBeenCalled();
  });

  it("offers account selection even when a central session already exists", async () => {
    await expect(
      ConsumerAuthorizationPage({ searchParams: Promise.resolve(request("select_account")) }),
    ).rejects.toThrow(/^redirect:\/login\?next=/);
    const destination = mocks.redirect.mock.calls.at(-1)?.[0];
    const next = new URL(destination!, "https://perminister.example").searchParams.get("next");
    expect(new URL(next!, "https://perminister.example").searchParams.get("prompt")).toBe("select_account");
    expect(mocks.createConsumerAuthorizationCode).not.toHaveBeenCalled();
  });

  it("shows an account chooser for clients that opt in", async () => {
    mocks.getClientSecurityPolicy.mockResolvedValue({ selectAccountOnSignIn: true });
    const result = await ConsumerAuthorizationPage({ searchParams: Promise.resolve(request()) });
    expect(result).toMatchObject({ props: { accountSelection: true, selectedSubjectId: subjectId } });
    expect(mocks.createConsumerAuthorizationCode).not.toHaveBeenCalled();
  });

  it("binds resource consent to the account displayed", async () => {
    const resource = "https://api.example.test/mcp";
    const profile = { ...client, resourceUris: [resource], oauthScopes: ["company:read"] };
    mocks.getOAuthAuthorizationClient.mockResolvedValue(oauthAuthorizationClient(profile));
    const result = await ConsumerAuthorizationPage({ searchParams: Promise.resolve({
      ...request(), resource, scope: "openid company:read",
    }) });
    expect(result).toMatchObject({ props: { selectedSubjectId: subjectId, signedInAs: "your account" } });
    expect(mocks.createConsumerAuthorizationCode).not.toHaveBeenCalled();
  });

  it("preserves the requested MFA level when redirecting to verification", async () => {
    const result = ConsumerAuthorizationPage({
      searchParams: Promise.resolve({ ...request(), acr_values: "urn:perminister:mfa" }),
    });
    await expect(result).rejects.toThrow(/^redirect:\/security\/verify\?next=/);
    const destination = mocks.redirect.mock.calls.at(-1)?.[0];
    const next = new URL(destination!, "https://perminister.example").searchParams.get("next");
    expect(new URL(next!, "https://perminister.example").searchParams.get("acr_values"))
      .toBe("urn:perminister:mfa");
    expect(mocks.createConsumerAuthorizationCode).not.toHaveBeenCalled();
  });

  it("shows an error instead of retrying indefinitely when code issuance fails", async () => {
    const result = await ConsumerAuthorizationPage({
      searchParams: Promise.resolve({ ...request(), error: "unavailable" }),
    });

    expect(result).toMatchObject({ props: { error: "unavailable" } });
    expect(mocks.createConsumerAuthorizationCode).not.toHaveBeenCalled();
  });
});
