import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  consumerServiceError: vi.fn(),
  organizationIdFromRequest: vi.fn(),
  requireConsumerJsonObjectRequest: vi.fn(),
  requireConsumerRequestContext: vi.fn(),
  isMailDeliveryConfigured: vi.fn(),
  sendProductInvitationEmail: vi.fn(),
  assignProductRoleToExistingAccount: vi.fn(),
  createProductInvitation: vi.fn(),
  getProductForOrganization: vi.fn(),
  listProductInvitations: vi.fn(),
  listProductMembers: vi.fn(),
  revokeProductInvitation: vi.fn(),
  setProductMemberAccessRole: vi.fn(),
  removeProductMember: vi.fn(),
  updateProductInvitationAccessRole: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/performance", () => ({
  withApiRoutePerformance: (_name: string, handler: unknown) => handler,
}));
vi.mock("@/lib/auth/consumer-route", () => ({
  consumerServiceError: mocks.consumerServiceError,
  organizationIdFromRequest: mocks.organizationIdFromRequest,
  requireConsumerJsonObjectRequest: mocks.requireConsumerJsonObjectRequest,
  requireConsumerRequestContext: mocks.requireConsumerRequestContext,
}));
vi.mock("@/lib/auth/mail", () => ({
  browserOriginFromHeaders: vi.fn(() => "https://perminister.example"),
  isMailDeliveryConfigured: mocks.isMailDeliveryConfigured,
  sendProductInvitationEmail: mocks.sendProductInvitationEmail,
}));
vi.mock("@/lib/auth/service", () => ({
  assignProductRoleToExistingAccount: mocks.assignProductRoleToExistingAccount,
  createProductInvitation: mocks.createProductInvitation,
  getProductForOrganization: mocks.getProductForOrganization,
  listProductInvitations: mocks.listProductInvitations,
  listProductMembers: mocks.listProductMembers,
  revokeProductInvitation: mocks.revokeProductInvitation,
  setProductMemberAccessRole: mocks.setProductMemberAccessRole,
  removeProductMember: mocks.removeProductMember,
  updateProductInvitationAccessRole: mocks.updateProductInvitationAccessRole,
}));

import { DELETE as deleteInvitation, PATCH as patchInvitation } from "@/app/api/auth/consumer/product-invitations/[invitationId]/route";
import { DELETE as deleteMember, PATCH as patchMember } from "@/app/api/auth/consumer/product-members/[subjectId]/route";
import { GET, POST } from "@/app/api/auth/consumer/product-members/route";

const organizationId = "11111111-1111-4111-8111-111111111111";
const subjectId = "22222222-2222-4222-8222-222222222222";
const invitationId = "33333333-3333-4333-8333-333333333333";
const accessRoleId = `role-${"a".repeat(32)}`;
const context = {
  client: { productId: "systemconcepts" },
  current: { subject: { subjectId } },
};

function request(path: string, method = "GET") {
  return new Request(`https://perminister.example${path}`, { method });
}

function jsonRequest(path: string, body: unknown, method = "PATCH") {
  return new Request(`https://perminister.example${path}`, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

const memberContext = { params: Promise.resolve({ subjectId }) };
const invitationContext = { params: Promise.resolve({ invitationId }) };

describe("consumer product roster API", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.consumerServiceError.mockImplementation((error: unknown) =>
      Response.json({ error: String(error) }, { status: 403 }),
    );
    mocks.requireConsumerRequestContext.mockResolvedValue(context);
    mocks.requireConsumerJsonObjectRequest.mockResolvedValue({
      ...context,
      body: { organizationId, email: "invitee@example.com", accessRoleId },
    });
    mocks.organizationIdFromRequest.mockReturnValue(organizationId);
    mocks.listProductMembers.mockResolvedValue([
      {
        membership: {
          subjectId,
          organizationId,
          role: "admin",
          permissionGrants: [
            {
              status: "active",
              scope: { kind: "product", organizationId, productId: "systemconcepts" },
              accessRole: { id: accessRoleId, name: "Teacher", role: "teacher" },
              grants: [
                {
                  scope: { kind: "product", organizationId, productId: "systemconcepts" },
                  actions: ["systemconcepts:access:teacher"],
                },
              ],
            },
          ],
        },
        email: "member@example.com",
        firstName: "Member",
        lastName: "One",
        emailVerified: true,
        legacyAccountId: "legacy-one",
        username: "member-one",
      },
    ]);
    mocks.listProductInvitations.mockResolvedValue([]);
    mocks.getProductForOrganization.mockResolvedValue({
      accessRoles: [
        {
          id: accessRoleId,
          name: "Teacher",
          description: "Teaching access",
          role: "teacher",
          actions: ["systemconcepts:access:teacher"],
          scopeKinds: ["product"],
        },
      ],
    });
    mocks.isMailDeliveryConfigured.mockReturnValue(true);
  });

  it("returns catalog roles and Perminister management level separately", async () => {
    const response = await GET(
      request(`/api/auth/consumer/product-members?organizationId=${organizationId}`),
    );
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(body.members[0]).toMatchObject({
      subjectId,
      membershipRole: "admin",
      role: "teacher",
      roleId: accessRoleId,
      legacyAccountId: "legacy-one",
    });
    expect(body.roles).toEqual([expect.objectContaining({ id: accessRoleId, role: "teacher" })]);
    expect(mocks.listProductMembers).toHaveBeenCalledWith(subjectId, organizationId, "systemconcepts");
  });

  it("reports an unassigned role when a member's grant is missing or no longer in the catalog", async () => {
    mocks.listProductMembers.mockResolvedValueOnce([
      {
        membership: {
          subjectId,
          role: "member",
          permissionGrants: [
            {
              status: "active",
              scope: { kind: "product", organizationId, productId: "systemconcepts" },
              accessRole: { id: "role-retired", name: "Retired teacher", role: "teacher" },
              grants: [
                {
                  scope: { kind: "product", organizationId, productId: "systemconcepts" },
                  actions: ["systemconcepts:access:teacher"],
                },
              ],
            },
          ],
        },
        email: "member@example.com",
        firstName: "Member",
        lastName: "One",
        emailVerified: true,
      },
    ]);

    const response = await GET(
      request(`/api/auth/consumer/product-members?organizationId=${organizationId}`),
    );
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.members[0]).toMatchObject({ roleId: null, role: null, roleName: null });
  });

  it("returns an authorization error when product membership management rejects the actor", async () => {
    mocks.listProductMembers.mockRejectedValue(new Error("You do not have permission."));
    const response = await GET(
      request(`/api/auth/consumer/product-members?organizationId=${organizationId}`),
    );
    expect(response.status).toBe(403);
    expect(mocks.consumerServiceError).toHaveBeenCalled();
  });

  it("adds an existing verified account without sending an invitation", async () => {
    mocks.assignProductRoleToExistingAccount.mockResolvedValue(true);
    const response = await POST(request("/api/auth/consumer/product-members", "POST"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "added" });
    expect(mocks.assignProductRoleToExistingAccount).toHaveBeenCalledWith(
      subjectId,
      organizationId,
      "systemconcepts",
      "invitee@example.com",
      accessRoleId,
    );
    expect(mocks.createProductInvitation).not.toHaveBeenCalled();
    expect(mocks.sendProductInvitationEmail).not.toHaveBeenCalled();
  });

  it("invites a new address with Perminister Member access and the selected app role", async () => {
    mocks.assignProductRoleToExistingAccount.mockResolvedValue(false);
    mocks.createProductInvitation.mockResolvedValue({
      invitation: { invitationId, email: "invitee@example.com" },
      token: "invitation-token",
      productName: "System Concepts",
    });
    const response = await POST(request("/api/auth/consumer/product-members", "POST"));
    expect(response.status).toBe(201);
    expect(mocks.createProductInvitation).toHaveBeenCalledWith(
      subjectId,
      organizationId,
      "systemconcepts",
      "invitee@example.com",
      "member",
      accessRoleId,
    );
    expect(mocks.sendProductInvitationEmail).toHaveBeenCalledWith(
      "invitee@example.com",
      "invitation-token",
      "System Concepts",
      "member",
      { origin: "https://perminister.example" },
    );
  });

  it("rejects role IDs that are not one of the supported System Concepts catalog roles", async () => {
    mocks.getProductForOrganization.mockResolvedValueOnce({
      accessRoles: [
        {
          id: accessRoleId,
          name: "Custom",
          role: "custom",
          actions: ["systemconcepts:access:custom"],
          scopeKinds: ["product"],
        },
      ],
    });

    const response = await POST(request("/api/auth/consumer/product-members", "POST"));

    expect(response.status).toBe(400);
    expect(mocks.assignProductRoleToExistingAccount).not.toHaveBeenCalled();
    expect(mocks.createProductInvitation).not.toHaveBeenCalled();
  });

  it("rejects a body organization that differs from the URL scope", async () => {
    mocks.requireConsumerJsonObjectRequest.mockResolvedValueOnce({
      ...context,
      body: {
        organizationId: "44444444-4444-4444-8444-444444444444",
        email: "invitee@example.com",
        accessRoleId,
      },
    });

    const response = await POST(
      request(`/api/auth/consumer/product-members?organizationId=${organizationId}`, "POST"),
    );

    expect(response.status).toBe(400);
    expect(mocks.assignProductRoleToExistingAccount).not.toHaveBeenCalled();
  });

  it("updates a member's System Concepts role without changing Perminister access level", async () => {
    mocks.setProductMemberAccessRole.mockResolvedValue("updated");
    const response = await patchMember(
      jsonRequest(`/api/auth/consumer/product-members/${subjectId}?organizationId=${organizationId}`, {
        organizationId,
        accessRoleId,
      }),
      memberContext,
    );
    expect(response.status).toBe(200);
    expect(mocks.setProductMemberAccessRole).toHaveBeenCalledWith(
      subjectId,
      organizationId,
      "systemconcepts",
      subjectId,
      accessRoleId,
    );
  });

  it("revokes product membership when removing a member", async () => {
    const response = await deleteMember(
      request(`/api/auth/consumer/product-members/${subjectId}?organizationId=${organizationId}`, "DELETE"),
      memberContext,
    );
    expect(response.status).toBe(200);
    expect(mocks.removeProductMember).toHaveBeenCalledWith(
      subjectId,
      organizationId,
      "systemconcepts",
      subjectId,
    );
  });

  it("updates and cancels pending invitations", async () => {
    const updated = await patchInvitation(
      jsonRequest(`/api/auth/consumer/product-invitations/${invitationId}?organizationId=${organizationId}`, {
        organizationId,
        accessRoleId,
      }),
      invitationContext,
    );
    const deleted = await deleteInvitation(
      request(`/api/auth/consumer/product-invitations/${invitationId}?organizationId=${organizationId}`, "DELETE"),
      invitationContext,
    );
    expect(updated.status).toBe(200);
    expect(deleted.status).toBe(200);
    expect(mocks.updateProductInvitationAccessRole).toHaveBeenCalledWith(
      subjectId,
      organizationId,
      "systemconcepts",
      invitationId,
      accessRoleId,
    );
    expect(mocks.revokeProductInvitation).toHaveBeenCalledWith(
      subjectId,
      organizationId,
      "systemconcepts",
      invitationId,
    );
  });
});
