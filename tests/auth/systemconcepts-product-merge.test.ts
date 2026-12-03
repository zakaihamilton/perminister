import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProductAccessRole } from "../../src/lib/auth/access-roles";
import type { AuthRecord, SubjectRecord } from "../../src/lib/auth/domain";
import {
  CONSUMER_CLIENT_ID,
  INVITATION_PRODUCT_RECORD_ID,
  MemoryStore,
  ORG_ADMIN_MEMBERSHIP_ID,
  ORGANIZATION_ID,
  ROLE_PRODUCT_RECORD_ID,
  ROLE_TARGET_MEMBERSHIP_ID,
  SUBJECT_ID,
  seedAuthorizationData,
  TRANSFER_DESTINATION_MEMBERSHIP_ID,
  TRANSFER_DESTINATION_PRODUCT_RECORD_ID,
} from "./helpers/memory-store";

const mocks = vi.hoisted(() => ({ store: undefined as unknown }));

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/auth/storage/spaces", () => ({
  createSpacesAuthStoreFromEnv: () => mocks.store,
}));

const now = "2026-01-01T00:00:00.000Z";
const legacyProductId = "system-concepts";
const canonicalProductId = "systemconcepts";
const legacyRole: ProductAccessRole = {
  id: "system-concepts-teacher",
  name: "Teacher",
  description: "Teaching access",
  role: "teacher",
  actions: ["system-concepts:access:teacher"],
  scopeKinds: ["product"],
};
const canonicalRole: ProductAccessRole = {
  ...legacyRole,
  id: "systemconcepts-teacher",
  actions: ["systemconcepts:access:teacher"],
};
const LEGACY_GRANT_ID = "14141414-1414-4414-8414-141414141414";
const CANONICAL_GRANT_ID = "15151515-1515-4515-8515-151515151515";
const MERGE_API_KEY_ID = "16161616-1616-4616-8616-161616161616";

function product(
  productRecordId: string,
  productId: string,
  accessRoles: ProductAccessRole[],
): AuthRecord {
  return {
    kind: "product",
    schemaVersion: 1,
    productRecordId: productRecordId as never,
    organizationId: ORGANIZATION_ID as never,
    productId,
    name: "System Concepts",
    description: "",
    websiteUrl: "https://systemconcepts.example",
    iconUrl: "",
    accessRoles,
    createdBySubjectId: SUBJECT_ID as never,
    createdAt: now,
    updatedAt: now,
  } as AuthRecord;
}

function grant(
  membershipId: string,
  productId: string,
  role: ProductAccessRole,
  status: "active" | "disabled" = "active",
): AuthRecord {
  const scope = {
    kind: "product" as const,
    organizationId: ORGANIZATION_ID as never,
    productId,
  };
  return {
    kind: "membership",
    schemaVersion: 1,
    membershipId: membershipId as never,
    subjectId: SUBJECT_ID as never,
    scope,
    grants: [{ scope, actions: role.actions }],
    accessRole: { id: role.id, name: role.name, role: role.role },
    status,
    createdAt: now,
    updatedAt: now,
  } as AuthRecord;
}

function orgMembership(
  id: string,
  productId: string,
  status: "active" | "disabled",
  role: "owner" | "admin" | "member",
  permissionGrants: AuthRecord[],
): AuthRecord {
  return {
    kind: "organization-membership",
    schemaVersion: 1,
    organizationMembershipId: id as never,
    organizationId: ORGANIZATION_ID as never,
    productId,
    subjectId: SUBJECT_ID as never,
    status,
    role,
    permissionGrants,
    createdAt: now,
    updatedAt: now,
  } as AuthRecord;
}

describe("System Concepts legacy product merge", () => {
  let store: MemoryStore;
  let service: typeof import("../../src/lib/auth/service");

  beforeEach(async () => {
    vi.resetModules();
    store = new MemoryStore();
    seedAuthorizationData(store);
    mocks.store = store;
    service = await import("../../src/lib/auth/service");
  });

  function seedMergeData() {
    store.seed(product(ROLE_PRODUCT_RECORD_ID, legacyProductId, [legacyRole]));
    store.seed(product(TRANSFER_DESTINATION_PRODUCT_RECORD_ID, canonicalProductId, [canonicalRole]));

    store.seed(
      orgMembership(
        TRANSFER_DESTINATION_MEMBERSHIP_ID,
        legacyProductId,
        "active",
        "admin",
        [grant(LEGACY_GRANT_ID, legacyProductId, legacyRole)],
      ),
    );
    store.seed(
      orgMembership(
        ORG_ADMIN_MEMBERSHIP_ID,
        canonicalProductId,
        "disabled",
        "member",
        [
          grant(
            CANONICAL_GRANT_ID,
            canonicalProductId,
            {
              ...canonicalRole,
              role: "student",
              id: "systemconcepts-student",
              actions: ["systemconcepts:access:student"],
            },
            "active",
          ),
        ],
      ),
    );

    const subject = store.records.get(store.key("subject", SUBJECT_ID))!.record as SubjectRecord;
    store.seed({
      ...subject,
      loginIdentifiers: [
        {
          kind: "username",
          productId: legacyProductId,
          value: "teacher-01",
          normalizedValue: "teacher-01",
        },
      ],
      emailVerificationExemptProducts: [legacyProductId],
      consumerProductStates: [
        { productId: legacyProductId, status: "active", sessionVersion: 3 },
        { productId: canonicalProductId, status: "active", sessionVersion: 7 },
      ],
      updatedAt: now,
    });

    store.seed({
      kind: "organization-invitation",
      schemaVersion: 1,
      invitationId: INVITATION_PRODUCT_RECORD_ID as never,
      organizationId: ORGANIZATION_ID as never,
      productId: legacyProductId,
      accessRoleId: legacyRole.id,
      email: "invitee@example.com",
      role: "member",
      verifierDigestHex: "a".repeat(64),
      createdBySubjectId: SUBJECT_ID as never,
      createdAt: now,
      expiresAt: "2027-01-01T00:00:00.000Z",
      consumedAt: null,
      revokedAt: null,
    } as AuthRecord);
    store.seed({
      kind: "consumer-client",
      schemaVersion: 1,
      consumerClientId: CONSUMER_CLIENT_ID as never,
      organizationId: ORGANIZATION_ID as never,
      productId: legacyProductId,
      appName: "System Concepts",
      appOrigin: "https://systemconcepts.example",
      oauthScopes: ["system-concepts:access:teacher", "openid"],
      sessionLifetimeMs: 60_000,
      selfRegistrationEnabled: false,
      verifier: { algorithm: "sha256", digestHex: "b".repeat(64) },
      status: "active",
      createdBySubjectId: SUBJECT_ID as never,
      createdAt: now,
      updatedAt: now,
      revokedAt: null,
    } as AuthRecord);
    store.seed({
      kind: "service-principal",
      schemaVersion: 1,
      servicePrincipalId: "12121212-1212-4212-8212-121212121212" as never,
      organizationId: ORGANIZATION_ID as never,
      productId: legacyProductId,
      name: "legacy integration",
      status: "active",
      createdBySubjectId: SUBJECT_ID as never,
      createdAt: now,
      updatedAt: now,
    } as AuthRecord);
    store.seed({
      kind: "api-key",
      schemaVersion: 1,
      apiKeyId: MERGE_API_KEY_ID as never,
      keyClass: "integration",
      owner: { kind: "subject", subjectId: SUBJECT_ID as never },
      scope: {
        kind: "product",
        organizationId: ORGANIZATION_ID as never,
        productId: legacyProductId,
      },
      actions: ["system-concepts:access:teacher"],
      verifier: { algorithm: "sha256", digestHex: "c".repeat(64) },
      status: "active",
      createdAt: now,
      expiresAt: null,
      revokedAt: null,
      rotatedFromApiKeyId: null,
    } as AuthRecord);
    store.seed({
      kind: "session",
      schemaVersion: 1,
      sessionId: "13131313-1313-4313-8313-131313131313" as never,
      subjectId: SUBJECT_ID as never,
      verifierDigestHex: "d".repeat(64),
      authVersion: 1,
      productId: legacyProductId,
      productSessionVersion: 3,
      oauthScopes: ["system-concepts:access:teacher"],
      createdAt: now,
      expiresAt: "2027-01-01T00:00:00.000Z",
      revokedAt: null,
    } as AuthRecord);
    store.seed({
      kind: "consumer-authorization-code",
      schemaVersion: 1,
      consumerAuthorizationCodeId: "19191919-1919-4919-8919-191919191919" as never,
      consumerClientId: CONSUMER_CLIENT_ID as never,
      subjectId: SUBJECT_ID as never,
      authVersion: 1,
      productSessionVersion: 3,
      codeDigestHex: "f".repeat(64),
      codeChallenge: "challenge",
      nonce: null,
      redirectUri: "https://systemconcepts.example/callback",
      scope: "system-concepts:access:teacher openid",
      createdAt: now,
      expiresAt: "2027-01-01T00:00:00.000Z",
      consumedAt: null,
    } as AuthRecord);
  }

  it("dry-runs all five products without writing and reports membership state", async () => {
    seedMergeData();
    store.seed({
      kind: "service-principal",
      schemaVersion: 1,
      servicePrincipalId: "17171717-1717-4717-8717-171717171717" as never,
      organizationId: ORGANIZATION_ID as never,
      productId: "nanogres",
      name: "worker",
      status: "active",
      createdBySubjectId: SUBJECT_ID as never,
      createdAt: now,
      updatedAt: now,
    } as AuthRecord);
    store.seed({
      kind: "api-key",
      schemaVersion: 1,
      apiKeyId: "18181818-1818-4818-8818-181818181818" as never,
      keyClass: "integration",
      owner: {
        kind: "service",
        servicePrincipalId: "17171717-1717-4717-8717-171717171717" as never,
      },
      scope: {
        kind: "product",
        organizationId: ORGANIZATION_ID as never,
        productId: "nanogres",
      },
      actions: ["workload.run"],
      verifier: { algorithm: "sha256", digestHex: "e".repeat(64) },
      status: "active",
      createdAt: now,
      expiresAt: null,
      revokedAt: null,
      rotatedFromApiKeyId: null,
    } as AuthRecord);

    const summary = await service.mergeSystemConceptsLegacyProduct(false);

    expect(summary.applied).toBe(false);
    expect(store.writes).toHaveLength(0);
    expect(summary.audit.map((entry) => entry.productId)).toEqual([
      "systemconcepts",
      "sentry8",
      "visitoring",
      "postparticle",
      "nanogres",
    ]);
    expect(summary.audit[0]).toMatchObject({
      products: 1,
      productAccounts: 1,
      activeProductAccounts: 1,
      disabledProductAccounts: 0,
      memberships: 1,
      activeMemberships: 1,
      disabledMemberships: 0,
      activeGrants: 1,
      disabledGrants: 1,
    });
    expect(summary.audit[4]).toMatchObject({ integrations: 0, apiKeys: 0 });
    expect(summary.unresolvedConflicts).toEqual([]);
  });

  it("moves legacy access and linked records under the canonical product while preserving legacy conflicts", async () => {
    seedMergeData();

    const summary = await service.mergeSystemConceptsLegacyProduct(true);

    expect(summary.applied).toBe(true);
    expect(summary.productsMerged).toBe(1);
    expect(summary.membershipsMoved).toBe(1);
    expect(summary.unresolvedConflicts).toEqual([]);

    const canonicalMembership = store.records.get(
      store.key("organization-membership", ORG_ADMIN_MEMBERSHIP_ID),
    )!.record as Extract<AuthRecord, { kind: "organization-membership" }>;
    expect(canonicalMembership).toMatchObject({
      kind: "organization-membership",
      productId: canonicalProductId,
      status: "active",
      role: "admin",
    });
    expect(canonicalMembership.permissionGrants).toHaveLength(2);
    expect(canonicalMembership.permissionGrants?.find((item) => item.membershipId === CANONICAL_GRANT_ID))
      .toMatchObject({ status: "disabled", accessRole: { id: "systemconcepts-student", role: "student" } });
    expect(canonicalMembership.permissionGrants?.find((item) => item.membershipId === LEGACY_GRANT_ID))
      .toMatchObject({
        scope: { kind: "product", productId: canonicalProductId },
        grants: [
          {
            scope: { kind: "product", productId: canonicalProductId },
            actions: ["systemconcepts:access:teacher"],
          },
        ],
        accessRole: { id: "systemconcepts-teacher", role: "teacher" },
        status: "active",
      });

    const mergedSubject = store.records.get(store.key("subject", SUBJECT_ID))!.record;
    expect(mergedSubject).toMatchObject({
      kind: "subject",
      loginIdentifiers: [
        {
          productId: canonicalProductId,
          normalizedValue: "teacher-01",
        },
      ],
      emailVerificationExemptProducts: [canonicalProductId],
      consumerProductStates: [
        { productId: canonicalProductId, status: "active", sessionVersion: 7 },
      ],
    });
    expect(store.removedProductUsernameIndexes).toContainEqual({
      productId: legacyProductId,
      username: "teacher-01",
      subjectId: SUBJECT_ID,
    });

    expect(store.records.get(store.key("organization-invitation", INVITATION_PRODUCT_RECORD_ID))?.record)
      .toMatchObject({ productId: canonicalProductId, accessRoleId: "systemconcepts-teacher" });
    expect(store.records.get(store.key("consumer-client", CONSUMER_CLIENT_ID))?.record)
      .toMatchObject({ productId: canonicalProductId, oauthScopes: ["systemconcepts:access:teacher", "openid"] });
    expect(store.records.get(store.key("service-principal", "12121212-1212-4212-8212-121212121212"))?.record)
      .toMatchObject({ productId: canonicalProductId });
    expect(store.records.get(store.key("api-key", MERGE_API_KEY_ID))?.record)
      .toMatchObject({ scope: { productId: canonicalProductId }, actions: ["systemconcepts:access:teacher"] });
    expect(store.records.get(store.key("session", "13131313-1313-4313-8313-131313131313"))?.record)
      .toMatchObject({ productId: canonicalProductId, productSessionVersion: 7, oauthScopes: ["systemconcepts:access:teacher"] });
    expect(store.records.get(store.key("consumer-authorization-code", "19191919-1919-4919-8919-191919191919"))?.record)
      .toMatchObject({ productSessionVersion: 7, scope: "systemconcepts:access:teacher openid" });
  });

  it("blocks apply when the current catalog cannot map a legacy grant", async () => {
    const unsupportedRole: ProductAccessRole = {
      ...legacyRole,
      id: "system-concepts-custom",
      role: "custom",
      actions: ["system-concepts:access:custom"],
    };
    store.seed(product(ROLE_PRODUCT_RECORD_ID, legacyProductId, [unsupportedRole]));
    store.seed(product(TRANSFER_DESTINATION_PRODUCT_RECORD_ID, canonicalProductId, [canonicalRole]));
    store.seed(
      orgMembership(
        TRANSFER_DESTINATION_MEMBERSHIP_ID,
        legacyProductId,
        "active",
        "member",
        [grant(LEGACY_GRANT_ID, legacyProductId, unsupportedRole)],
      ),
    );

    const summary = await service.mergeSystemConceptsLegacyProduct(true);

    expect(summary.applied).toBe(false);
    expect(summary.unresolvedConflicts).toEqual([
      expect.objectContaining({ recordKind: "membership", recordId: LEGACY_GRANT_ID }),
    ]);
    expect(store.writes).toHaveLength(0);
    expect(store.records.get(store.key("organization-membership", TRANSFER_DESTINATION_MEMBERSHIP_ID))?.record)
      .toMatchObject({ productId: legacyProductId });
  });
});
