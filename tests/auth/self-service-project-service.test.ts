import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthRecord } from "../../src/lib/auth/domain";
import {
  MemoryStore,
  ORGANIZATION_ID,
  SUBJECT_ID,
  seedAuthorizationData,
  seedConsumerProductMembership,
  TRANSFER_DESTINATION_PRODUCT_RECORD_ID,
} from "./helpers/memory-store";

const mocks = vi.hoisted(() => ({ store: undefined as unknown }));

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/auth/storage/spaces", () => ({
  createSpacesAuthStoreFromEnv: () => mocks.store,
}));

describe("self-service project provisioning service", () => {
  let store: MemoryStore;
  let service: typeof import("../../src/lib/auth/service");

  beforeEach(async () => {
    vi.resetModules();
    vi.stubEnv("PERMINISTER_ADMIN_EMAILS", "");
    store = new MemoryStore();
    seedAuthorizationData(store);
    store.seed({
      kind: "product",
      schemaVersion: 1,
      productRecordId: TRANSFER_DESTINATION_PRODUCT_RECORD_ID as never,
      organizationId: ORGANIZATION_ID as never,
      productId: "sentry8",
      name: "Sentry8",
      description: "",
      websiteUrl: "https://sentry8.example.com",
      iconUrl: "",
      createdBySubjectId: SUBJECT_ID as never,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as AuthRecord);
    seedConsumerProductMembership(store, SUBJECT_ID, "sentry8");
    mocks.store = store;
    service = await import("../../src/lib/auth/service");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("grants and retrieves the configured personal project using its non-UUID project ID", async () => {
    await service.bootstrapSelfServiceProjectAdmin(
      SUBJECT_ID as never,
      "sentry8",
      ORGANIZATION_ID,
    );

    await expect(
      service.hasSelfServiceProjectAdminGrant(SUBJECT_ID as never, "sentry8", ORGANIZATION_ID),
    ).resolves.toBe(true);
    expect(
      store.events.some((event) => event.type === "consumer.self-service-project-bootstrapped"),
    ).toBe(true);
  });

  it("does not provision products without an explicit self-service policy", async () => {
    await expect(
      service.bootstrapSelfServiceProjectAdmin(SUBJECT_ID as never, "systemconcepts", ORGANIZATION_ID),
    ).rejects.toThrow("Personal project access is unavailable.");
  });

  it("does not restore a disabled personal project grant", async () => {
    await service.bootstrapSelfServiceProjectAdmin(
      SUBJECT_ID as never,
      "sentry8",
      ORGANIZATION_ID,
    );
    const membership = await store.readOrganizationMembership(
      ORGANIZATION_ID,
      SUBJECT_ID,
      "sentry8",
    );
    expect(membership).not.toBeNull();
    store.seed({
      ...membership!,
      permissionGrants: membership!.permissionGrants?.map((grant) => ({
        ...grant,
        status: "disabled",
      })),
    } as AuthRecord);

    const eventCount = store.events.length;
    await expect(
      service.bootstrapSelfServiceProjectAdmin(SUBJECT_ID as never, "sentry8", ORGANIZATION_ID),
    ).rejects.toBeInstanceOf(service.SelfServiceProjectGrantUnavailableError);
    await expect(
      service.hasSelfServiceProjectAdminGrant(SUBJECT_ID as never, "sentry8", ORGANIZATION_ID),
    ).resolves.toBe(false);
    expect(store.events).toHaveLength(eventCount);
  });

  it("does not write duplicate events when the personal project grant already exists", async () => {
    await service.bootstrapSelfServiceProjectAdmin(
      SUBJECT_ID as never,
      "sentry8",
      ORGANIZATION_ID,
    );
    const eventCount = store.events.length;

    await service.bootstrapSelfServiceProjectAdmin(
      SUBJECT_ID as never,
      "sentry8",
      ORGANIZATION_ID,
    );

    expect(store.events).toHaveLength(eventCount);
  });
});
