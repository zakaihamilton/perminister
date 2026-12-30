import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  consumerRequestContext: vi.fn(),
  bootstrapPersonalProjectAdmin: vi.fn(),
  hasPersonalProjectAdminGrant: vi.fn(),
  getConsumerClientRecord: vi.fn(),
  consumerSignupStatus: vi.fn(),
}));

vi.mock("@/lib/auth/consumer-route", () => ({
  consumerRequestContext: mocks.consumerRequestContext,
}));
vi.mock("@/lib/auth/performance", () => ({
  withApiRoutePerformance: (_name: string, handler: unknown) => handler,
}));
vi.mock("@/lib/auth/self-service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/self-service")>()),
  consumerSignupStatus: mocks.consumerSignupStatus,
}));
vi.mock("@/lib/auth/service", () => ({
  bootstrapPersonalProjectAdmin: mocks.bootstrapPersonalProjectAdmin,
  hasPersonalProjectAdminGrant: mocks.hasPersonalProjectAdminGrant,
  getConsumerClientRecord: mocks.getConsumerClientRecord,
}));

import { POST } from "@/app/api/auth/consumer/self-service-project/route";
import { personalProjectId } from "@/lib/auth/self-service";

function context(productId = "example-product", enabled = true, verified = true) {
  return {
    client: {
      clientId: "client-1",
      productId,
      selfRegistrationEnabled: true,
      selfServiceProjectEnabled: enabled,
    },
    current: {
      session: { mfaVerifiedAt: "2026-01-01T00:00:00.000Z" },
      subject: {
        subjectId: "subject-1",
        emailVerifiedAt: verified ? new Date() : null,
        emailVerificationExempt: false,
      },
    },
  };
}

function request() {
  return new Request("https://perminister.test/api", { method: "POST" });
}

describe("self-service project bootstrap", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.consumerRequestContext.mockResolvedValue(context());
    mocks.getConsumerClientRecord.mockResolvedValue({
      status: "active",
      selfRegistrationEnabled: true,
      selfServiceProjectEnabled: true,
      organizationId: "org-1",
      productId: "example-product",
    });
    mocks.consumerSignupStatus.mockResolvedValue({ open: true });
  });

  it("requires an explicit client opt-in and verified identity", async () => {
    mocks.consumerRequestContext.mockResolvedValue(context("example-product", false));
    expect((await POST(request())).status).toBe(403);
    mocks.consumerRequestContext.mockResolvedValue(context("example-product", true, false));
    expect((await POST(request())).status).toBe(403);
    expect(mocks.bootstrapPersonalProjectAdmin).not.toHaveBeenCalled();
  });

  it("provisions a deterministic project for any opted-in product", async () => {
    const response = await POST(request());
    const resourceId = personalProjectId("example-product", "subject-1");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      organizationId: "org-1", productId: "example-product", resourceId,
    });
    expect(mocks.bootstrapPersonalProjectAdmin).toHaveBeenCalledWith(
      "subject-1", "example-product", "org-1", resourceId, "2026-01-01T00:00:00.000Z",
    );
  });

  it("allows existing admins while signups are paused without regranting access", async () => {
    mocks.consumerSignupStatus.mockResolvedValue({ open: false });
    mocks.hasPersonalProjectAdminGrant.mockResolvedValue(true);
    expect((await POST(request())).status).toBe(200);
    expect(mocks.bootstrapPersonalProjectAdmin).not.toHaveBeenCalled();
    mocks.hasPersonalProjectAdminGrant.mockResolvedValue(false);
    expect((await POST(request())).status).toBe(403);
  });

  it("rejects a revoked or reconfigured client", async () => {
    mocks.getConsumerClientRecord.mockResolvedValue({
      status: "revoked", organizationId: "org-1", productId: "example-product",
    });
    expect((await POST(request())).status).toBe(503);
    expect(mocks.bootstrapPersonalProjectAdmin).not.toHaveBeenCalled();
  });
});
