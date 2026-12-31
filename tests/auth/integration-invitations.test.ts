import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  policy: vi.fn(), role: vi.fn(), create: vi.fn(), revoke: vi.fn(),
  read: vi.fn(), write: vi.fn(), membership: vi.fn(), record: vi.fn(), subject: vi.fn(), product: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/auth/security/mfa", () => ({ getClientSecurityPolicy: mocks.policy }));
vi.mock("../../src/lib/auth/service/core", () => ({ requireProductRoleUnlocked: mocks.role }));
vi.mock("../../src/lib/auth/service/invitations", () => ({ createProductInvitation: mocks.create, revokeProductInvitation: mocks.revoke }));
vi.mock("../../src/lib/auth/service/persistence", () => ({
  loadRecord: mocks.record, loadSubjectUnlocked: mocks.subject,
  store: () => ({ readSecurityState: mocks.read, writeSecurityState: mocks.write, readOrganizationMembership: mocks.membership,
    readProduct: mocks.product }),
}));

import {
  createIntegrationInvitation, invitationCompletionRedirect, InvitationRequestConflict, redeemInvitationCompletion,
} from "../../src/lib/auth/service/integration-invitations";
import type { SubjectId } from "../../src/lib/auth/domain";

const id = "11111111-1111-4111-8111-111111111111";
const requestId = "22222222-2222-4222-8222-222222222222";
const invitationId = "33333333-3333-4333-8333-333333333333";
const subjectId = id as SubjectId;
const uri = "https://app.example.test/invitations/complete";
const state = "s".repeat(43);
const input = { actorId: subjectId, clientId: id, productId: "example", organizationId: id, requestId,
  email: "person@example.test", role: "member" as const, state };
const token = `${invitationId}.${"t".repeat(43)}`;

describe("product invitation integration", () => {
  let values: Map<string, unknown>;
  beforeEach(() => {
    vi.resetAllMocks();
    values = new Map();
    mocks.read.mockImplementation(async (key: string) => structuredClone(values.get(key) ?? null));
    mocks.write.mockImplementation(async (key: string, value: unknown) => { values.set(key, structuredClone(value)); });
    mocks.policy.mockResolvedValue({ invitationApiEnabled: true, invitationCallbackUri: uri });
    mocks.role.mockResolvedValue({ role: "owner" });
    mocks.create.mockResolvedValue({ invitation: { invitationId, email: input.email }, token, productName: "Example" });
    mocks.revoke.mockResolvedValue(undefined);
    mocks.membership.mockResolvedValue({ status: "active", role: "member" });
    mocks.product.mockResolvedValue({ organizationId: id });
    mocks.subject.mockResolvedValue({ status: "active", primaryEmail: input.email });
    mocks.record.mockImplementation(async (kind: string) => kind === "consumer-client"
      ? { record: { status: "active", productId: input.productId, organizationId: id } }
      : { record: { invitationId, productId: input.productId, organizationId: id, consumedAt: "now", email: input.email,
        verifierDigestHex: createHash("sha256").update(token).digest("hex"), completion: { clientId: id, uri, state } } });
  });

  it("sends once for identical retries and rejects changed requests", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const result = await createIntegrationInvitation(input, send);
    expect(result).toEqual({ status: "invited", invitationId });
    expect(await createIntegrationInvitation(input, send)).toEqual(result);
    expect(send).toHaveBeenCalledTimes(1);
    expect(mocks.create).toHaveBeenCalledWith(subjectId, id, "example", input.email, "member", undefined, { clientId: id, uri, state });
    await expect(createIntegrationInvitation({ ...input, email: "other@example.test" }, send)).rejects.toBeInstanceOf(InvitationRequestConflict);
  });

  it("requires opt-in, state and the correct management role", async () => {
    const send = vi.fn();
    mocks.policy.mockResolvedValueOnce({ invitationApiEnabled: false });
    await expect(createIntegrationInvitation(input, send)).rejects.toThrow();
    await expect(createIntegrationInvitation({ ...input, state: "short" }, send)).rejects.toThrow();
    mocks.role.mockResolvedValue({ role: "admin" });
    await expect(createIntegrationInvitation({ ...input, role: "admin" }, send)).rejects.toThrow();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
  });

  it("rejects a client from another publisher and permits an installed shared product", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    mocks.product.mockResolvedValueOnce({ organizationId: "another-publisher" });
    await expect(createIntegrationInvitation(input, send)).rejects.toThrow("does not manage");
    expect(mocks.create).not.toHaveBeenCalled();
    const installationId = "44444444-4444-4444-8444-444444444444";
    mocks.product.mockResolvedValueOnce({ organizationId: installationId, sharedProductRef: { sourceOrganizationId: id } });
    await expect(createIntegrationInvitation({ ...input, organizationId: installationId }, send))
      .resolves.toMatchObject({ status: "invited" });
  });

  it("revokes a possibly delivered invitation when delivery fails", async () => {
    await expect(createIntegrationInvitation(input, vi.fn().mockRejectedValue(new Error("delivery failed")))).rejects.toThrow("delivery failed");
    expect(mocks.revoke).toHaveBeenCalledWith(subjectId, id, "example", invitationId);
    await expect(createIntegrationInvitation(input, vi.fn())).rejects.toBeInstanceOf(InvitationRequestConflict);
  });

  it("issues a bound, single-use code after acceptance", async () => {
    const redirect = await invitationCompletionRedirect(token, subjectId);
    const url = new URL(redirect!);
    expect(url.origin + url.pathname).toBe(uri);
    expect(url.searchParams.get("state")).toBe(state);
    const code = url.searchParams.get("code")!;
    expect(await redeemInvitationCompletion("other-client", input.productId, code)).toBeNull();
    expect(await redeemInvitationCompletion(id, input.productId, code)).toEqual({
      subjectId, organizationId: id, productId: input.productId, invitationId, role: "member", accessRoleIds: [],
    });
    expect(await redeemInvitationCompletion(id, input.productId, code)).toBeNull();
  });

  it("returns the current membership role and only active roles for this product", async () => {
    const redirect = await invitationCompletionRedirect(token, subjectId);
    const code = new URL(redirect!).searchParams.get("code")!;
    const scope = { kind: "product", organizationId: id, productId: input.productId };
    mocks.membership.mockResolvedValue({ status: "active", role: "admin", permissionGrants: [
      { status: "active", scope, accessRole: { id: "manager" } },
      { status: "active", scope, accessRole: { id: "manager" } },
      { status: "disabled", scope, accessRole: { id: "old-role" } },
      { status: "active", scope: { ...scope, productId: "other" }, accessRole: { id: "other-role" } },
      { status: "active", scope: { ...scope, organizationId: "other" }, accessRole: { id: "other-org" } },
    ] });
    expect(await redeemInvitationCompletion(id, input.productId, code)).toMatchObject({
      invitationId, role: "admin", accessRoleIds: ["manager"],
    });
  });

  it("rejects a completion if the bound invitation no longer matches", async () => {
    const redirect = await invitationCompletionRedirect(token, subjectId);
    const code = new URL(redirect!).searchParams.get("code")!;
    mocks.record.mockResolvedValueOnce({ record: { invitationId: "different", consumedAt: "now" } });
    expect(await redeemInvitationCompletion(id, input.productId, code)).toBeNull();
    expect(await redeemInvitationCompletion(id, input.productId, code)).toMatchObject({ invitationId });
  });

  it("rejects changed callbacks, revoked membership and a different email", async () => {
    mocks.subject.mockResolvedValueOnce({ status: "active", primaryEmail: "other@example.test" });
    expect(await invitationCompletionRedirect(token, subjectId)).toBeNull();
    const redirect = await invitationCompletionRedirect(token, subjectId);
    const code = new URL(redirect!).searchParams.get("code")!;
    mocks.policy.mockResolvedValueOnce({ invitationApiEnabled: true, invitationCallbackUri: "https://app.example.test/new" });
    expect(await redeemInvitationCompletion(id, input.productId, code)).toBeNull();
    mocks.membership.mockResolvedValueOnce({ status: "disabled" });
    expect(await redeemInvitationCompletion(id, input.productId, code)).toBeNull();
  });
});
