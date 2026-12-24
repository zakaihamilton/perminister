import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthRecord, OrganizationId, SubjectId } from "../../src/lib/auth/domain";
import {
  CONSUMER_CLIENT_ID,
  MemoryStore,
  ORGANIZATION_ID,
  SUBJECT_ID,
  seedAuthorizationData,
  seedConsumerProductMembership,
} from "./helpers/memory-store";

const mocks = vi.hoisted(() => ({ store: undefined as unknown }));

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/auth/storage/spaces", () => ({
  createSpacesAuthStoreFromEnv: () => mocks.store,
}));

const EXAMPLE_CLIENT_ID = "12121212-1212-4121-8121-121212121212";
const SERVICE_PRINCIPAL_ID = "78787878-7878-4787-8787-787878787878";
const SERVICE_API_KEY_ID = "89898989-8989-4898-8898-898989898989";
const SERVICE_API_KEY_TOKEN = `pmk_${SERVICE_API_KEY_ID}_${"b".repeat(43)}`;

function seedConsumerClient(
  store: MemoryStore,
  overrides: Partial<Extract<AuthRecord, { kind: "consumer-client" }>> = {},
) {
  const now = new Date().toISOString();
  store.seed({
    kind: "consumer-client",
    schemaVersion: 1,
    consumerClientId: CONSUMER_CLIENT_ID as never,
    organizationId: ORGANIZATION_ID as OrganizationId,
    productId: "atlas",
    appName: "Atlas App",
    appOrigin: "https://atlas.example.com",
    redirectUris: ["https://atlas.example.com/auth/perminister/callback"],
    resourceUris: ["https://mcp.atlas.example.com/mcp/default"],
    oauthScopes: ["project.read"],
    sessionLifetimeMs: 60 * 60 * 1000,
    selfRegistrationEnabled: false,
    verifier: { algorithm: "sha256", digestHex: createHash("sha256").update("secret").digest("hex") },
    status: "active",
    createdBySubjectId: SUBJECT_ID as SubjectId,
    createdAt: now,
    updatedAt: now,
    revokedAt: null,
    ...overrides,
  } as AuthRecord);
}

describe("security hardening regressions", () => {
  let store: MemoryStore;
  let service: typeof import("../../src/lib/auth/service");

  beforeEach(async () => {
    vi.resetModules();
    store = new MemoryStore();
    seedAuthorizationData(store);
    mocks.store = store;
    service = await import("../../src/lib/auth/service");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("prevents new Google identities while allowing existing accounts to sign in", async () => {
    const identity = {
      providerSubject: "google-sub-paused",
      email: "paused@example.com",
      emailVerified: true,
      allowCreate: false,
    };
    await expect(service.signInWithGoogle(identity)).rejects.toBeInstanceOf(
      service.ExternalIdentitySignupPausedError,
    );
    await expect(service.findAccountByEmail(identity.email)).resolves.toBeNull();

    const existing = await service.registerAccount(identity.email, "existing-password-long-123");
    const linked = await service.signInWithGoogle(identity);
    expect(linked.subjectId).toBe(existing.subjectId);
    await expect(service.signInWithGoogle(identity)).resolves.toMatchObject({
      subjectId: existing.subjectId,
    });
  });

  it("clears unverified passwords and revokes prior sessions when external OIDC links an unverified account", async () => {
    const preRegistered = await service.registerAccount(
      "victim@example.com",
      "attacker-chosen-password-123",
    );
    const attackerSession = await service.createSession(preRegistered.subjectId);
    expect(await service.getSessionFromToken(attackerSession.token)).not.toBeNull();

    const linked = await service.signInWithGoogle({
      providerSubject: "google-sub-victim",
      email: "victim@example.com",
      emailVerified: true,
      firstName: "Victim",
    });

    expect(linked.subjectId).toBe(preRegistered.subjectId);
    expect(linked.emailVerifiedAt).not.toBeNull();
    expect(linked.passwordCredential).toBeNull();
    expect(linked.authVersion).toBe(preRegistered.authVersion + 1);
    await expect(service.getSessionFromToken(attackerSession.token)).resolves.toBeNull();
    await expect(
      service.authenticate("victim@example.com", "attacker-chosen-password-123"),
    ).rejects.toThrow("Email or password is incorrect.");
  });

  it("preserves existing password and sessions when external OIDC links an already-verified account", async () => {
    const verified = await service.registerAccount(
      "verified@example.com",
      "legitimate-user-password-123",
    );
    store.seed({ ...verified, emailVerifiedAt: new Date().toISOString() });
    const existingSession = await service.createSession(verified.subjectId);

    const linked = await service.signInWithGoogle({
      providerSubject: "google-sub-verified",
      email: "verified@example.com",
      emailVerified: true,
    });

    expect(linked.passwordCredential).not.toBeNull();
    expect(linked.authVersion).toBe(verified.authVersion);
    await expect(service.getSessionFromToken(existingSession.token)).resolves.not.toBeNull();
  });

  it("rejects resource-bound OAuth tokens on first-party consumer session validation", async () => {
    seedConsumerClient(store);
    const registration = await service.registerOAuthClient(
      "Third-Party MCP Client",
      ["https://mcp-client.example.com/callback"],
      ["project.read"],
    );
    const codeVerifier = "v".repeat(43);
    const codeChallenge = createHash("sha256").update(codeVerifier).digest("base64url");
    const code = await service.createConsumerAuthorizationCode(
      SUBJECT_ID as SubjectId,
      registration.oauthClientId,
      codeChallenge,
      null,
      "https://mcp-client.example.com/callback",
      "project.read",
      "https://mcp.atlas.example.com/mcp/default",
      CONSUMER_CLIENT_ID,
    );
    const exchanged = await service.exchangeConsumerAuthorizationCode(
      code,
      registration.oauthClientId,
      codeVerifier,
      "https://mcp-client.example.com/callback",
      "https://mcp.atlas.example.com/mcp/default",
    );

    expect(exchanged.session.resource).toBe("https://mcp.atlas.example.com/mcp/default");
    expect(exchanged.session.oauthClientId).toBe(registration.oauthClientId);
    await expect(
      service.getConsumerSessionFromToken(exchanged.token, CONSUMER_CLIENT_ID),
    ).resolves.toBeNull();
    await expect(
      service.authorizeApiKey(
        exchanged.token,
        {
          organizationId: ORGANIZATION_ID,
          productId: "atlas",
          resourceKind: "project",
          resourceId: "billing",
          action: "project.read",
          resource: "https://mcp.atlas.example.com/mcp/default",
        },
        CONSUMER_CLIENT_ID,
      ),
    ).resolves.toEqual({ authorized: true, subjectId: SUBJECT_ID });
  });

  it("scopes Example product consumer recovery tokens to non-admin accounts with Example product entitlement", async () => {
    seedConsumerClient(store, {
      consumerClientId: EXAMPLE_CLIENT_ID as never,
      productId: "example-product",
      appName: "Example product",
      resourceUris: [],
      oauthScopes: [],
    });
    const nonSentryUser = await service.registerAccount(
      "other@example.com",
      "other-account-password-123",
    );
    store.seed({ ...nonSentryUser, emailVerifiedAt: new Date().toISOString() });

    const sentryMember = await service.registerAccount(
      "member@example-product.example",
      "example-product-member-password-123",
    );
    store.seed({ ...sentryMember, emailVerifiedAt: new Date().toISOString() });
    seedConsumerProductMembership(store, sentryMember.subjectId, "example-product");

    const adminUser = await service.registerAccount(
      "admin@perminister.example",
      "platform-admin-password-123",
    );
    store.seed({ ...adminUser, emailVerifiedAt: new Date().toISOString() });
    vi.stubEnv("PERMINISTER_ADMIN_EMAILS", "admin@perminister.example");

    await expect(
      service.issueConsumerRecoveryAction("other@example.com", "example-product", EXAMPLE_CLIENT_ID),
    ).resolves.toBeNull();
    await expect(
      service.issueConsumerRecoveryAction(
        "admin@perminister.example",
        "example-product",
        EXAMPLE_CLIENT_ID,
      ),
    ).resolves.toBeNull();
    await expect(
      service.issueConsumerRecoveryAction(
        "member@example-product.example",
        "example-product",
        EXAMPLE_CLIENT_ID,
      ),
    ).resolves.toMatchObject({
      email: "member@example-product.example",
      token: expect.any(String),
    });
  });

  it("rejects wildcard redirect URIs in dynamic OAuth client registration", async () => {
    await expect(
      service.registerOAuthClient("Wildcard Client", ["https://*.attacker.example/callback"]),
    ).rejects.toThrow();

    const route = await import("../../src/app/oauth/register/route");
    const response = await route.POST(
      new Request("https://www.perminister.com/oauth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Wildcard Client",
          redirect_uris: ["https://*.attacker.example/callback"],
        }),
      }),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "invalid_redirect_uri" });
  });

  it("verifies active invitations before allowing duplicate-email registration hints", async () => {
    const owner = await service.registerAccount("owner@example.com", "owner-account-password-123");
    store.seed({ ...owner, emailVerifiedAt: new Date().toISOString() });
    store.seed({
      kind: "organization-membership",
      schemaVersion: 1,
      organizationMembershipId: "91919191-9191-4919-8919-919191919191" as never,
      organizationId: ORGANIZATION_ID as OrganizationId,
      subjectId: owner.subjectId,
      role: "owner",
      status: "active",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as AuthRecord);

    const { token } = await service.createOrganizationInvitation(
      owner.subjectId,
      ORGANIZATION_ID,
      "invited@example.com",
      "admin",
    );

    await expect(service.hasActiveInvitationForEmail("bogus-token", "invited@example.com")).resolves.toBe(
      false,
    );
    await expect(service.hasActiveInvitationForEmail(token, "someone-else@example.com")).resolves.toBe(
      false,
    );
    await expect(service.hasActiveInvitationForEmail(token, "invited@example.com")).resolves.toBe(
      true,
    );
  });

  it("denies service principal API keys when the organization is unapproved", async () => {
    const now = new Date().toISOString();
    store.seed({
      kind: "service-principal",
      schemaVersion: 1,
      servicePrincipalId: SERVICE_PRINCIPAL_ID as never,
      organizationId: ORGANIZATION_ID as OrganizationId,
      productId: "atlas",
      name: "Atlas Integration",
      status: "active",
      createdBySubjectId: SUBJECT_ID as SubjectId,
      createdAt: now,
      updatedAt: now,
    } as AuthRecord);
    store.seed({
      kind: "api-key",
      schemaVersion: 1,
      apiKeyId: SERVICE_API_KEY_ID as never,
      keyClass: "integration",
      owner: { kind: "service", servicePrincipalId: SERVICE_PRINCIPAL_ID as never },
      scope: {
        kind: "product",
        organizationId: ORGANIZATION_ID as OrganizationId,
        productId: "atlas",
      },
      actions: ["project.read"],
      verifier: {
        algorithm: "sha256",
        digestHex: createHash("sha256").update(SERVICE_API_KEY_TOKEN).digest("hex"),
      },
      status: "active",
      createdAt: now,
      expiresAt: null,
      revokedAt: null,
      rotatedFromApiKeyId: null,
    } as AuthRecord);

    const authRequest = {
      organizationId: ORGANIZATION_ID,
      productId: "atlas",
      resourceKind: "project" as const,
      resourceId: "billing",
      action: "project.read",
    };

    await expect(service.authorizeApiKey(SERVICE_API_KEY_TOKEN, authRequest)).resolves.toEqual({
      authorized: true,
      servicePrincipalId: SERVICE_PRINCIPAL_ID,
    });

    const organization = store.records.get(store.key("organization", ORGANIZATION_ID))!
      .record as Extract<AuthRecord, { kind: "organization" }>;
    store.seed({ ...organization, approvalStatus: "rejected" });

    await expect(service.authorizeApiKey(SERVICE_API_KEY_TOKEN, authRequest)).resolves.toEqual({
      authorized: false,
    });
  });

  it("rejects oversized JSON payloads on organization preference updates", async () => {
    const route = await import("../../src/app/api/dashboard/organization-preference/route");
    const response = await route.POST(
      new Request("https://www.perminister.com/api/dashboard/organization-preference", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Sec-Fetch-Site": "same-origin",
        },
        body: JSON.stringify({ organizationId: "x".repeat(5 * 1024) }),
      }),
    );
    expect(response.status).toBe(413);
  });

  it("enforces OAuth DCR gating, TTL expiry, and administrator revocation", async () => {
    const route = await import("../../src/app/oauth/register/route");
    const oidc = await import("../../src/lib/auth/oidc");

    vi.stubEnv("PERMINISTER_OIDC_ISSUER", "https://www.perminister.com");
    vi.stubEnv("PERMINISTER_DISABLE_OAUTH_DCR", "true");
    const disabledResponse = await route.POST(
      new Request("https://www.perminister.com/oauth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Blocked Client",
          redirect_uris: ["https://client.example/callback"],
        }),
      }),
    );
    expect(disabledResponse.status).toBe(403);
    expect(oidc.getOAuthAuthorizationServerMetadata()).not.toHaveProperty("registration_endpoint");

    vi.stubEnv("PERMINISTER_DISABLE_OAUTH_DCR", "false");
    vi.stubEnv("PERMINISTER_OAUTH_DCR_INITIAL_ACCESS_TOKEN", "initial-registration-secret-token");
    const unauthorizedResponse = await route.POST(
      new Request("https://www.perminister.com/oauth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          client_name: "Gated Client",
          redirect_uris: ["https://client.example/callback"],
        }),
      }),
    );
    expect(unauthorizedResponse.status).toBe(401);

    const authorizedResponse = await route.POST(
      new Request("https://www.perminister.com/oauth/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer initial-registration-secret-token",
        },
        body: JSON.stringify({
          client_name: "Gated Client",
          redirect_uris: ["https://client.example/callback"],
        }),
      }),
    );
    expect(authorizedResponse.status).toBe(201);
    const created = (await authorizedResponse.json()) as { client_id: string };

    // Expired dynamic client is rejected and can be pruned by platform admin
    const admin = await service.registerAccount("admin@perminister.example", "admin-password-12345");
    store.seed({ ...admin, emailVerifiedAt: new Date().toISOString() });
    vi.stubEnv("PERMINISTER_ADMIN_EMAILS", "admin@perminister.example");

    const record = await service.getOAuthClientRegistration(created.client_id);
    expect(record?.expiresAt).toBeTruthy();
    store.seed({
      ...record!,
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    seedConsumerClient(store);
    await expect(
      service.getOAuthAuthorizationClient(created.client_id, "https://mcp.atlas.example"),
    ).resolves.toBeNull();

    const listed = await service.listOAuthClientRegistrationsForAdministrator(admin.subjectId);
    expect(listed.find((item) => item.oauthClientId === created.client_id)?.expired).toBe(true);

    const pruned = await service.revokeExpiredOAuthClientRegistrationsForAdministrator(admin.subjectId);
    expect(pruned.revokedCount).toBe(1);
    const afterPrune = await service.getOAuthClientRegistration(created.client_id);
    expect(afterPrune?.status).toBe("revoked");
  });

  it("uses __Host- session cookie in production and validates signed activity cookies", async () => {
    const cookiesMod = await import("../../src/lib/auth/session-cookies");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PERMINISTER_IDENTITY_INDEX_SECRET", "s".repeat(48));

    expect(cookiesMod.sessionCookieName()).toBe("__Host-perminister_session");
    expect(cookiesMod.sessionCookieOptions().secure).toBe(true);
    expect(cookiesMod.sessionCookieOptions().path).toBe("/");

    const sessionId = "11111111-1111-4111-8111-111111111111";
    const nowMs = Date.now();
    const activityCookie = cookiesMod.createSessionActivityCookieValue(sessionId, nowMs - 20 * 60 * 1000);
    expect(activityCookie).toBeTruthy();
    expect(cookiesMod.parseSessionActivityCookie(activityCookie, sessionId, nowMs)).toBeGreaterThan(0);
    expect(
      cookiesMod.parseSessionActivityCookie(activityCookie, "22222222-2222-4222-8222-222222222222", nowMs),
    ).toBeNull();

    // Throttled refresh fires when activity cookie is older than 15 minutes and within idle timeout
    const refreshed = cookiesMod.refreshedSessionActivityCookie(
      {
        get(name: string) {
          if (name === "__Host-perminister_session") return { value: `${sessionId}.${"a".repeat(43)}` };
          if (name === "__Host-perminister_session_activity") return { value: activityCookie! };
          return undefined;
        },
      },
      nowMs,
    );
    expect(refreshed?.name).toBe("__Host-perminister_session_activity");

    // Expired idle activity cookie is NOT refreshed
    const staleCookie = cookiesMod.createSessionActivityCookieValue(
      sessionId,
      nowMs - 8 * 24 * 60 * 60 * 1000,
    );
    expect(
      cookiesMod.refreshedSessionActivityCookie(
        {
          get(name: string) {
            if (name === "__Host-perminister_session") return { value: `${sessionId}.${"a".repeat(43)}` };
            if (name === "__Host-perminister_session_activity") return { value: staleCookie! };
            return undefined;
          },
        },
        nowMs,
      ),
    ).toBeNull();
  });

  it("supports product-agnostic password-proxy client config and delegated recovery delivery", async () => {
    const proxyMod = await import("../../src/lib/auth/consumer-password-proxy");
    vi.stubEnv("PERMINISTER_PASSWORD_PROXY_CLIENT_IDS", "client-a, client-b");
    vi.stubEnv("PERMINISTER_ENABLE_CONSUMER_PASSWORD_LOGIN", "true");

    expect(proxyMod.isConsumerPasswordProxyClient("client-a")).toBe(true);
    expect(proxyMod.isConsumerPasswordProxyClient("client-b")).toBe(true);
    expect(proxyMod.isConsumerPasswordProxyClient("client-c")).toBe(false);
    expect(proxyMod.isConsumerPasswordProxyLoginEnabled()).toBe(true);
    expect(proxyMod.consumerPasswordMinimumLength("client-a")).toBe(8);
    expect(proxyMod.consumerPasswordMinimumLength("client-c")).toBe(15);
    expect(proxyMod.isDelegatedRecoveryDelivery("client", "atlas")).toBe(true);
    expect(proxyMod.isDelegatedRecoveryDelivery("atlas", "atlas")).toBe(true);
    expect(proxyMod.isDelegatedRecoveryDelivery("other", "atlas")).toBe(false);
  });
});
