import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONSUMER_CLIENT_ID, MemoryStore, ORGANIZATION_ID, SUBJECT_ID, seedAuthorizationData } from "./helpers/memory-store";

const mocks = vi.hoisted(() => ({ store: undefined as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/auth/storage/spaces", () => ({ createSpacesAuthStoreFromEnv: () => mocks.store }));

import { saveClientSecurityPolicy } from "../../src/lib/auth/security/mfa";
import { getClientCompany, registerClientCompany, requestClientCompany } from "../../src/lib/auth/service/company-onboarding";

const current = { subject: { subjectId: SUBJECT_ID }, session: {} } as never;
const policy = { requireMfa: false, sensitiveActions: [], freshSeconds: 300, onboarding: "integration" };

describe("company onboarding in the primary store", () => {
  const store = new MemoryStore();
  beforeEach(async () => {
    vi.stubEnv("PERMINISTER_MFA_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    store.records.clear();
    store.securityState.clear();
    store.events.length = 0;
    store.writes.length = 0;
    seedAuthorizationData(store);
    mocks.store = store;
    await saveClientSecurityPolicy(CONSUMER_CLIENT_ID, "atlas", ORGANIZATION_ID, policy, SUBJECT_ID);
  });
  afterEach(() => vi.unstubAllEnvs());

  it("creates one pending company for concurrent requests with the same external ID", async () => {
    const [first, second] = await Promise.all([
      requestClientCompany(CONSUMER_CLIENT_ID, current, "external-1", "Example"),
      requestClientCompany(CONSUMER_CLIENT_ID, current, "external-1", "Example"),
    ]);
    expect(first.organizationId).toBe(second.organizationId);
    expect(first.status).toBe("pending");
    expect(await getClientCompany(CONSUMER_CLIENT_ID, "atlas", SUBJECT_ID as never, "external-1"))
      .toMatchObject({ organizationId: first.organizationId, status: "pending" });
  });

  it("rejects binding the same external ID to a different organization", async () => {
    const membership = {
      kind: "organization-membership", schemaVersion: 1,
      organizationMembershipId: "55555555-5555-4555-8555-555555555555",
      organizationId: ORGANIZATION_ID, subjectId: SUBJECT_ID, role: "owner", status: "active",
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    } as const;
    store.seed(membership as never);
    await registerClientCompany(CONSUMER_CLIENT_ID, "atlas", current, ORGANIZATION_ID, "external-1");
    await expect(requestClientCompany(CONSUMER_CLIENT_ID, current, "external-1", "Other"))
      .resolves.toMatchObject({ organizationId: ORGANIZATION_ID });
    await expect(registerClientCompany(CONSUMER_CLIENT_ID, "atlas", current,
      "66666666-6666-4666-8666-666666666666", "external-1")).rejects.toThrow();
  });
});
