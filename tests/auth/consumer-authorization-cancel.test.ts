import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  redirect: vi.fn((destination: string) => {
    throw new Error(`redirect:${destination}`);
  }),
  createConsumerAuthorizationCode: vi.fn(),
  getOAuthAuthorizationClient: vi.fn(),
  getCurrentSession: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/security/mfa", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/security/mfa")>()),
  getClientSecurityPolicy: async () => ({ requireMfa: false, sensitiveActions: [], freshSeconds: 300, onboarding: "manual" }),
  getMfaProof: async () => null,
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/auth/service", () => ({
  createConsumerAuthorizationCode: mocks.createConsumerAuthorizationCode,
  getOAuthAuthorizationClient: mocks.getOAuthAuthorizationClient,
  getCurrentSession: mocks.getCurrentSession,
}));

import {
  approveConsumerAuthorizationAction,
  cancelConsumerAuthorizationAction,
} from "@/app/oauth/authorize/action";

const clientId = "11111111-1111-4111-8111-111111111111";
const state = "s".repeat(43);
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

function authorizationForm() {
  const form = new FormData();
  form.set("client_id", clientId);
  form.set("redirect_uri", "https://postparticle.example/auth/perminister/callback");
  form.set("response_type", "code");
  form.set("state", state);
  form.set("nonce", "n".repeat(43));
  form.set("scope", "openid profile email perminister_api");
  form.set("code_challenge", "c".repeat(43));
  form.set("code_challenge_method", "S256");
  return form;
}

function legacyAuthorizationForm() {
  const form = new FormData();
  form.set("client_id", clientId);
  form.set("redirect_uri", "https://visitoring.example/auth/perminister/callback");
  form.set("response_type", "code");
  form.set("state", state);
  form.set("code_challenge", "c".repeat(43));
  form.set("code_challenge_method", "S256");
  return form;
}

describe("consumer authorization cancellation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getOAuthAuthorizationClient.mockResolvedValue(oauthAuthorizationClient(client));
  });

  afterEach(() => vi.unstubAllEnvs());

  it("restarts selection if the signed-in account changed in another tab", async () => {
    mocks.getCurrentSession.mockResolvedValue({ subject: { subjectId: "different-subject" }, session: { sessionId: "session" } });
    const form = authorizationForm();
    form.set("expected_subject_id", "previous-subject");
    await expect(approveConsumerAuthorizationAction(form)).rejects.toThrow(/^redirect:\/login\?next=/);
    expect(mocks.createConsumerAuthorizationCode).not.toHaveBeenCalled();
  });

  it("returns to the exact registered callback with the original state", async () => {
    await expect(cancelConsumerAuthorizationAction(authorizationForm())).rejects.toThrow(
      `redirect:https://postparticle.example/auth/perminister/callback?error=access_denied&state=${state}`,
    );
    expect(mocks.getOAuthAuthorizationClient).toHaveBeenCalledWith(clientId, null);
  });

  it("cancels a legacy request when compatibility is enabled", async () => {
    vi.stubEnv("PERMINISTER_ENABLE_LEGACY_CONSUMER_OAUTH", "true");
    mocks.getOAuthAuthorizationClient.mockResolvedValue(oauthAuthorizationClient({
      ...client,
      productId: "visitoring",
      appOrigin: "https://visitoring.example",
    }));

    await expect(cancelConsumerAuthorizationAction(legacyAuthorizationForm())).rejects.toThrow(
      `redirect:https://visitoring.example/auth/perminister/callback?error=access_denied&state=${state}`,
    );
  });

  it("issues a code for a legacy request without adding empty OIDC fields", async () => {
    vi.stubEnv("PERMINISTER_ENABLE_LEGACY_CONSUMER_OAUTH", "true");
    mocks.getOAuthAuthorizationClient.mockResolvedValue(oauthAuthorizationClient({
      ...client,
      productId: "visitoring",
      appOrigin: "https://visitoring.example",
    }));
    mocks.getCurrentSession.mockResolvedValue({
      subject: { subjectId: "22222222-2222-4222-8222-222222222222" },
      session: { sessionId: "browser-session" },
    });
    mocks.createConsumerAuthorizationCode.mockResolvedValue("code-value");

    const form = legacyAuthorizationForm();
    form.set("expected_subject_id", "22222222-2222-4222-8222-222222222222");
    await expect(approveConsumerAuthorizationAction(form)).rejects.toThrow(
      `redirect:https://visitoring.example/auth/perminister/callback?code=code-value&state=${state}`,
    );
    expect(mocks.createConsumerAuthorizationCode).toHaveBeenCalledWith(
      "22222222-2222-4222-8222-222222222222",
      clientId,
      "c".repeat(43),
      null,
      "https://visitoring.example/auth/perminister/callback",
      null,
      null,
      clientId,
      null,
    );
  });
});
