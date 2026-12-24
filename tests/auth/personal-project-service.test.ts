import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthRecord } from "@/lib/auth/domain";
import { personalProjectId } from "@/lib/auth/self-service";
import { MemoryStore, ORGANIZATION_ID, seedAuthorizationData, SUBJECT_ID } from "./helpers/memory-store";

const mocks = vi.hoisted(() => ({ store: undefined as unknown }));
vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/auth/storage/spaces", () => ({
  createSpacesAuthStoreFromEnv: () => mocks.store,
}));

describe("personal project grants", () => {
  let store: MemoryStore;
  let service: typeof import("@/lib/auth/service");
  const product = "atlas";
  const projectId = personalProjectId(product, SUBJECT_ID);

  beforeEach(async () => {
    vi.resetModules();
    store = new MemoryStore();
    seedAuthorizationData(store);
    mocks.store = store;
    service = await import("@/lib/auth/service");
  });

  it("grants only the caller's deterministic project and is idempotent", async () => {
    await expect(service.bootstrapPersonalProjectAdmin(
      SUBJECT_ID as never, product, ORGANIZATION_ID, "another-project",
    )).rejects.toThrow("Personal project access is unavailable");
    await service.bootstrapPersonalProjectAdmin(
      SUBJECT_ID as never, product, ORGANIZATION_ID, projectId,
    );
    await expect(service.hasPersonalProjectAdminGrant(
      SUBJECT_ID as never, product, ORGANIZATION_ID, projectId,
    )).resolves.toBe(true);
    const writes = store.writes.length;
    await service.bootstrapPersonalProjectAdmin(
      SUBJECT_ID as never, product, ORGANIZATION_ID, projectId,
    );
    expect(store.writes).toHaveLength(writes);
  });

  it("does not restore a disabled grant", async () => {
    await service.bootstrapPersonalProjectAdmin(
      SUBJECT_ID as never, product, ORGANIZATION_ID, projectId,
    );
    const membership = await store.readOrganizationMembership(ORGANIZATION_ID, SUBJECT_ID, product);
    expect(membership).toBeTruthy();
    const disabled = {
      ...membership!,
      permissionGrants: membership!.permissionGrants?.map((grant) =>
        grant.scope.kind === "project" && grant.scope.projectId === projectId
          ? { ...grant, status: "disabled" as const } : grant,
      ),
    };
    store.seed(disabled as AuthRecord);
    await expect(service.bootstrapPersonalProjectAdmin(
      SUBJECT_ID as never, product, ORGANIZATION_ID, projectId,
    )).rejects.toThrow("Personal project access has been changed");
    await expect(service.hasPersonalProjectAdminGrant(
      SUBJECT_ID as never, product, ORGANIZATION_ID, projectId,
    )).resolves.toBe(false);
  });
});
