import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  consumerRequestContext,
  bootstrapPersonalProjectAdmin,
  hasPersonalProjectAdminGrant,
  getConsumerClientRecord,
  sentry8SelfServiceSignupsOpen,
} = vi.hoisted(() => ({
  consumerRequestContext: vi.fn(),
  bootstrapPersonalProjectAdmin: vi.fn(),
  hasPersonalProjectAdminGrant: vi.fn(),
  getConsumerClientRecord: vi.fn(),
  sentry8SelfServiceSignupsOpen: vi.fn(),
}));

vi.mock("@/lib/auth/consumer-route", () => ({ consumerRequestContext }));
vi.mock("@/lib/auth/performance", () => ({
  withApiRoutePerformance: (_name: string, handler: unknown) => handler,
}));
vi.mock("@/lib/auth/sentry8-self-service", () => ({
  sentry8SelfServiceSignupsOpen,
}));
vi.mock("@/lib/auth/service", () => ({
  bootstrapPersonalProjectAdmin,
  hasPersonalProjectAdminGrant,
  getConsumerClientRecord,
}));

import { POST } from "@/app/api/auth/consumer/self-service-project/route";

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

describe("self-service project bootstrap", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("rejects callers from other consumer products before granting access", async () => {
    consumerRequestContext.mockResolvedValue(context("other-product"));

    const response = await POST(new Request("https://perminister.test/api"));

    expect(response.status).toBe(403);
    expect(bootstrapPersonalProjectAdmin).not.toHaveBeenCalled();
    expect(hasPersonalProjectAdminGrant).not.toHaveBeenCalled();
  });
});
