import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ policy: vi.fn(), record: vi.fn(), subject: vi.fn(), read: vi.fn(), write: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/auth/security/mfa", () => ({ getClientSecurityPolicy: mocks.policy }));
vi.mock("../../src/lib/auth/service/persistence", () => ({
  loadRecord: mocks.record, loadSubjectUnlocked: mocks.subject,
  store: () => ({ readSecurityState: mocks.read, writeSecurityState: mocks.write }),
}));

import type { SubjectId } from "../../src/lib/auth/domain";
import {
  beginInvitationPreverification, consumeInvitationTicketUnlocked, exchangeInvitationPreverification,
  resolveInvitationReferenceUnlocked,
} from "../../src/lib/auth/service/invitation-preverification";

const id = "11111111-1111-4111-8111-111111111111";
const subjectId = id as SubjectId;
const token = `${id}.${"t".repeat(43)}`;
const uri = "https://app.example.test/verify";
const state = "s".repeat(43);

describe("invitation pre-verification", () => {
  let values: Map<string, unknown>;
  let invitation: { consumedAt: string | null; revokedAt: string | null; [key: string]: unknown };
  beforeEach(() => {
    vi.resetAllMocks();
    values = new Map();
    invitation = { invitationId: id, organizationId: id, productId: "example", email: "person@example.test",
      verifierDigestHex: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 60_000).toISOString(), consumedAt: null, revokedAt: null,
      completion: { clientId: id, verificationUri: uri, state } };
    mocks.record.mockImplementation(async (kind: string) => kind === "consumer-client"
      ? { record: { status: "active", productId: "example" } } : { record: invitation });
    mocks.subject.mockResolvedValue({ status: "active", primaryEmail: "person@example.test" });
    mocks.policy.mockResolvedValue({ invitationApiEnabled: true, invitationVerificationUri: uri });
    mocks.read.mockImplementation(async (key: string) => structuredClone(values.get(key) ?? null));
    mocks.write.mockImplementation(async (key: string, value: unknown) => { values.set(key, structuredClone(value)); });
  });

  it("verifies before membership and issues a subject-bound single-use return ticket", async () => {
    const redirect = new URL((await beginInvitationPreverification(token, subjectId))!);
    expect(redirect.origin + redirect.pathname).toBe(uri);
    expect(redirect.searchParams.get("state")).toBe(state);
    expect(redirect.toString()).not.toContain(token);
    const code = redirect.searchParams.get("code")!;
    expect(await exchangeInvitationPreverification("wrong", "example", code, false)).toBeNull();
    expect(await exchangeInvitationPreverification(id, "example", code, false)).toMatchObject({ kind: "identity", subjectId, email: "person@example.test" });
    const approved = await exchangeInvitationPreverification(id, "example", code, true);
    expect(approved?.kind).toBe("approved");
    if (approved?.kind !== "approved") throw new Error("Expected approval");
    expect(await exchangeInvitationPreverification(id, "example", code, true)).toBeNull();
    expect(await resolveInvitationReferenceUnlocked("other" as SubjectId, approved.ticket)).toBeNull();
    const reference = await resolveInvitationReferenceUnlocked(subjectId, approved.ticket);
    expect(reference?.invitationId).toBe(id);
    await consumeInvitationTicketUnlocked(reference);
    expect(await resolveInvitationReferenceUnlocked(subjectId, approved.ticket)).toBeNull();
    invitation.consumedAt = new Date().toISOString();
    expect(await resolveInvitationReferenceUnlocked(subjectId, approved.ticket, true)).toMatchObject({ invitationId: id });
  });

  it("rejects wrong accounts, revoked invitations and changed policies", async () => {
    mocks.subject.mockResolvedValueOnce({ status: "active", primaryEmail: "other@example.test" });
    await expect(beginInvitationPreverification(token, subjectId)).rejects.toThrow();
    const redirect = new URL((await beginInvitationPreverification(token, subjectId))!);
    const code = redirect.searchParams.get("code")!;
    mocks.policy.mockResolvedValueOnce({ invitationApiEnabled: true, invitationVerificationUri: "https://app.example.test/changed" });
    expect(await exchangeInvitationPreverification(id, "example", code, true)).toBeNull();
    invitation.revokedAt = new Date().toISOString();
    expect(await exchangeInvitationPreverification(id, "example", code, false)).toBeNull();
  });

  it("rejects expired checks and invalid invitation secrets", async () => {
    await expect(beginInvitationPreverification(`${id}.${"x".repeat(43)}`, subjectId)).rejects.toThrow();
    const redirect = new URL((await beginInvitationPreverification(token, subjectId))!);
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.now() + 6 * 60_000);
      expect(await exchangeInvitationPreverification(id, "example", redirect.searchParams.get("code")!, true)).toBeNull();
    } finally { vi.useRealTimers(); }
  });
});
