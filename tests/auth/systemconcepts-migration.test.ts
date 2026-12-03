import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SubjectRecord } from "../../src/lib/auth/domain";
import { MemoryStore, SUBJECT_ID, seedAuthorizationData } from "./helpers/memory-store";

const mocks = vi.hoisted(() => ({ store: undefined as unknown }));

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/auth/storage/spaces", () => ({
  createSpacesAuthStoreFromEnv: () => mocks.store,
}));

describe("System Concepts identity import", () => {
  let store: MemoryStore;
  let service: typeof import("../../src/lib/auth/service");

  beforeEach(async () => {
    vi.resetModules();
    store = new MemoryStore();
    seedAuthorizationData(store);
    mocks.store = store;
    service = await import("../../src/lib/auth/service");
  });

  it("links a legacy product username before the product-id merge runs", async () => {
    const currentSubject = store.records.get(store.key("subject", SUBJECT_ID))!.record as SubjectRecord;
    store.seed({
      ...currentSubject,
      primaryEmail: null,
      loginIdentifiers: [
        {
          kind: "username",
          productId: "system-concepts",
          value: "teacher-01",
          normalizedValue: "teacher-01",
        },
      ],
      emailVerificationExemptProducts: ["system-concepts"],
      updatedAt: new Date().toISOString(),
    });

    const summary = await service.importSystemConceptsLegacyIdentities(
      [
        {
          id: "teacher-01",
          passwordHash: `$2b$10$${"a".repeat(53)}`,
        },
      ],
      true,
    );

    expect(summary).toMatchObject({ total: 1, imported: 0, linked: 1, applied: true, conflicts: [] });
    const subject = store.records.get(store.key("subject", SUBJECT_ID))?.record;
    expect(subject).toMatchObject({
      kind: "subject",
      loginIdentifiers: [
        {
          kind: "username",
          productId: "systemconcepts",
          normalizedValue: "teacher-01",
        },
      ],
      legacySources: [{ source: "systemconcepts", accountId: "teacher-01" }],
    });
    expect([...store.records.values()].filter((value) => value.record.kind === "subject")).toHaveLength(1);
  });
});
