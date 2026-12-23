import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  consumerProductPolicy: vi.fn(),
  consumerRequestContext: vi.fn(),
  bootstrapSelfServiceProjectAdmin: vi.fn(),
  hasSelfServiceProjectAdminGrant: vi.fn(),
  getConsumerClientRecord: vi.fn(),
  selfServiceProjectResourceId: vi.fn(),
  selfServiceProjectSignupsOpen: vi.fn(),
  SelfServiceProjectGrantUnavailableError: class extends Error {},
}));

vi.mock("@/lib/auth/consumer-policy", () => ({
  consumerProductPolicy: mocks.consumerProductPolicy,
}));
vi.mock("@/lib/auth/consumer-route", () => ({ consumerRequestContext: mocks.consumerRequestContext }));
vi.mock("@/lib/auth/performance", () => ({
  withApiRoutePerformance: (_name: string, handler: unknown) => handler,
}));
vi.mock("@/lib/auth/self-service-project", () => ({
  selfServiceProjectResourceId: mocks.selfServiceProjectResourceId,
  selfServiceProjectSignupsOpen: mocks.selfServiceProjectSignupsOpen,
}));
vi.mock("@/lib/auth/service", () => ({
  bootstrapSelfServiceProjectAdmin: mocks.bootstrapSelfServiceProjectAdmin,
  hasSelfServiceProjectAdminGrant: mocks.hasSelfServiceProjectAdminGrant,
  getConsumerClientRecord: mocks.getConsumerClientRecord,
  SelfServiceProjectGrantUnavailableError: mocks.SelfServiceProjectGrantUnavailableError,
}));

import { POST } from "@/app/api/auth/consumer/self-service-project/route";

const organizationId = "11111111-1111-4111-8111-111111111111";
const resourceId = "example-product-personal-0123456789abcdef01234567";
const policy = {
  resourceIdPrefix: "example-product-personal",
  signupsStatusUrlEnvVar: "EXAMPLE_PRODUCT_SELF_SERVICE_STATUS_URL",
  waitlistPath: "/self-service-waitlist",
};

function context(productId: string) {
  return {
    client: {
      clientId: "client-1",
      productId,
      selfRegistrationEnabled: true,
    },
    current: {
      subject: {
        subjectId: "subject-1",
        emailVerifiedAt: new Date(),
        emailVerificationExempt: false,
      },
    },
  };
}

function request() {
  return new Request("https://perminister.test/api/auth/consumer/self-service-project", {
    method: "POST",
  });
}

describe("self-service project bootstrap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.consumerProductPolicy.mockImplementation((productId: string) => ({
      selfServiceProject: productId === "example-product" ? policy : null,
    }));
    mocks.consumerRequestContext.mockResolvedValue(context("example-product"));
    mocks.getConsumerClientRecord.mockResolvedValue({
      productId: "example-product",
      organizationId,
    });
    mocks.selfServiceProjectResourceId.mockReturnValue(resourceId);
    mocks.selfServiceProjectSignupsOpen.mockResolvedValue(true);
    mocks.hasSelfServiceProjectAdminGrant.mockResolvedValue(false);
  });

  it("provisions a project for any opted-in product", async () => {
    const response = await POST(request());
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({ organizationId, productId: "example-product", resourceId });
    expect(mocks.bootstrapSelfServiceProjectAdmin).toHaveBeenCalledWith(
      "subject-1",
      "example-product",
      organizationId,
    );
    expect(mocks.selfServiceProjectResourceId).toHaveBeenCalledWith(policy, "subject-1");
  });

  it("rejects products without an explicit self-service policy", async () => {
    mocks.consumerRequestContext.mockResolvedValue(context("ordinary-product"));

    const response = await POST(request());

    expect(response.status).toBe(403);
    expect(mocks.selfServiceProjectSignupsOpen).not.toHaveBeenCalled();
    expect(mocks.bootstrapSelfServiceProjectAdmin).not.toHaveBeenCalled();
    expect(mocks.hasSelfServiceProjectAdminGrant).not.toHaveBeenCalled();
  });

  it("keeps an existing personal project available while signups are paused", async () => {
    mocks.selfServiceProjectSignupsOpen.mockResolvedValue(false);
    mocks.hasSelfServiceProjectAdminGrant.mockResolvedValue(true);

    const response = await POST(request());

    expect(response.status).toBe(200);
    expect(mocks.hasSelfServiceProjectAdminGrant).toHaveBeenCalledWith(
      "subject-1",
      "example-product",
      organizationId,
    );
    expect(mocks.bootstrapSelfServiceProjectAdmin).not.toHaveBeenCalled();
  });

  it("blocks new personal projects while signups are paused", async () => {
    mocks.selfServiceProjectSignupsOpen.mockResolvedValue(false);

    const response = await POST(request());

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "self_service_signups_paused" });
    expect(mocks.bootstrapSelfServiceProjectAdmin).not.toHaveBeenCalled();
  });

  it("rejects a client whose registered product does not match the authenticated product", async () => {
    mocks.getConsumerClientRecord.mockResolvedValue({
      productId: "another-product",
      organizationId,
    });

    const response = await POST(request());

    expect(response.status).toBe(503);
    expect(mocks.bootstrapSelfServiceProjectAdmin).not.toHaveBeenCalled();
  });

  it("returns forbidden when an existing personal project grant cannot be restored", async () => {
    mocks.bootstrapSelfServiceProjectAdmin.mockRejectedValue(
      new mocks.SelfServiceProjectGrantUnavailableError(),
    );

    const response = await POST(request());

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "self_service_unavailable" });
  });
});
