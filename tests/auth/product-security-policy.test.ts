import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthRecord } from "../../src/lib/auth/domain";
import {
  CONSUMER_CLIENT_ID,
  MemoryStore,
  ORGANIZATION_ID,
  ORG_MEMBERSHIP_ID,
  ROLE_PRODUCT_RECORD_ID,
  SUBJECT_ID,
  seedAuthorizationData,
} from "./helpers/memory-store";

const mocks = vi.hoisted(() => ({
  store: undefined as unknown,
  policies: new Map<string, unknown>(),
  savePolicy: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/auth/storage/spaces", () => ({
  createSpacesAuthStoreFromEnv: () => mocks.store,
}));
vi.mock("../../src/lib/auth/security/database", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/auth/security/database")>()),
  securityLedgerInitialized: async () => true,
}));
vi.mock("../../src/lib/auth/security/mfa", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/lib/auth/security/mfa")>()),
  getClientSecurityPolicy: async (clientId: string, required: boolean) => {
    const policy = mocks.policies.get(clientId);
    if (!policy && required) throw new Error("Policy unavailable.");
    return policy;
  },
  saveClientSecurityPolicy: mocks.savePolicy,
}));

const policy = {
  requireMfa: true,
  sensitiveActions: ["project.write"],
  freshSeconds: 300,
  onboarding: "manual",
};

describe("publisher security policy", () => {
  let store: MemoryStore;
  let managePolicy: typeof import("../../src/lib/auth/service/consumer-clients").manageConsumerClientSecurityPolicy;
  let isSensitive: typeof import("../../src/lib/auth/service/product-security").isProductSensitiveAction;

  function product() {
    return store.records.get(store.key("product", ROLE_PRODUCT_RECORD_ID))!
      .record as Extract<AuthRecord, { kind: "product" }>;
  }

  beforeEach(async () => {
    vi.resetModules();
    mocks.policies.clear();
    mocks.savePolicy.mockReset();
    store = new MemoryStore();
    seedAuthorizationData(store);
    const membership = store.records.get(store.key("organization-membership", ORG_MEMBERSHIP_ID))!
      .record as Extract<AuthRecord, { kind: "organization-membership" }>;
    store.seed({ ...membership, role: "owner" });
    const now = new Date().toISOString();
    store.seed({
      kind: "consumer-client", schemaVersion: 1, consumerClientId: CONSUMER_CLIENT_ID as never,
      organizationId: ORGANIZATION_ID as never, productId: "atlas", appName: "Atlas",
      appOrigin: null, sessionLifetimeMs: 3600000, selfRegistrationEnabled: false,
      verifier: { algorithm: "sha256", digestHex: "a".repeat(64) }, status: "active",
      createdBySubjectId: SUBJECT_ID as never, createdAt: now, updatedAt: now, revokedAt: null,
    });
    mocks.store = store;
    ({ manageConsumerClientSecurityPolicy: managePolicy } =
      await import("../../src/lib/auth/service/consumer-clients"));
    ({ isProductSensitiveAction: isSensitive } =
      await import("../../src/lib/auth/service/product-security"));
    mocks.savePolicy.mockImplementation(async (clientId: string, _productId: string, _organizationId: string, value: unknown) => {
      expect(product().hasManagedClientSecurityPolicy).toBe(true);
      mocks.policies.set(clientId, value);
    });
  });

  it("avoids listing clients for products without managed policies", async () => {
    expect(await isSensitive(product(), "project.write")).toBe(false);
    expect(store.listRequests).toBe(0);
  });

  it("marks the publisher before saving and enforces sensitive actions", async () => {
    await managePolicy(SUBJECT_ID as never, ORGANIZATION_ID, "atlas", CONSUMER_CLIENT_ID, policy);
    expect(product().hasManagedClientSecurityPolicy).toBe(true);
    expect(await isSensitive(product(), "project.write")).toBe(true);
    expect(await isSensitive(product(), "project.read")).toBe(false);
  });

  it("fails closed if the first policy save is interrupted", async () => {
    mocks.savePolicy.mockRejectedValue(new Error("Database unavailable."));
    await expect(
      managePolicy(SUBJECT_ID as never, ORGANIZATION_ID, "atlas", CONSUMER_CLIENT_ID, policy),
    ).rejects.toThrow("Database unavailable.");
    expect(product().hasManagedClientSecurityPolicy).toBe(true);
    await expect(isSensitive(product(), "project.write")).rejects.toThrow("Policy unavailable.");
  });

  it("checks the publisher policy for shared installations", async () => {
    await managePolicy(SUBJECT_ID as never, ORGANIZATION_ID, "atlas", CONSUMER_CLIENT_ID, policy);
    const installation = {
      ...product(), productRecordId: "12121212-1212-4212-8212-121212121212" as never,
      organizationId: "23232323-2323-4323-8323-232323232323" as never,
      hasManagedClientSecurityPolicy: undefined,
      sharedProductRef: {
        sourceOrganizationId: ORGANIZATION_ID as never,
        sourceProductRecordId: ROLE_PRODUCT_RECORD_ID as never,
        sourceProductId: "atlas", detachedAt: null,
      },
    };
    expect(await isSensitive(installation, "project.write")).toBe(true);
  });
});
