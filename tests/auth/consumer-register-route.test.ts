import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  consumerProductPolicy: vi.fn(),
  requireConsumerClient: vi.fn(),
  consumeConsumerVerificationQuota: vi.fn(),
  readConsumerJsonBody: vi.fn(),
  sendConsumerVerificationIfNeeded: vi.fn(),
  registerAccount: vi.fn(),
  selfServiceProjectSignupsOpen: vi.fn(),
}));

vi.mock("@/lib/auth/consumer-policy", () => ({
  consumerProductPolicy: mocks.consumerProductPolicy,
}));
vi.mock("@/lib/auth/consumer-route", () => ({
  consumeConsumerVerificationQuota: mocks.consumeConsumerVerificationQuota,
  readConsumerJsonBody: mocks.readConsumerJsonBody,
  requireConsumerClient: mocks.requireConsumerClient,
  sendConsumerVerificationIfNeeded: mocks.sendConsumerVerificationIfNeeded,
}));
vi.mock("@/lib/auth/performance", () => ({
  withApiRoutePerformance: (_name: string, handler: unknown) => handler,
}));
vi.mock("@/lib/auth/self-service-project", () => ({
  selfServiceProjectSignupsOpen: mocks.selfServiceProjectSignupsOpen,
}));
vi.mock("@/lib/auth/service", () => ({ registerAccount: mocks.registerAccount }));

import { POST } from "@/app/api/auth/consumer/register/route";

const policy = {
  resourceIdPrefix: "example-product-personal",
  signupsStatusUrlEnvVar: "EXAMPLE_PRODUCT_SELF_SERVICE_STATUS_URL",
  waitlistPath: "/self-service-waitlist",
};

function registrationRequest() {
  return new Request("https://perminister.test/api/auth/consumer/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "new-user@example.test",
      password: "a-long-enough-password",
    }),
  });
}

describe("consumer registration self-service project gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.consumerProductPolicy.mockImplementation((productId: string) => ({
      selfServiceProject: productId === "example-product" ? policy : null,
    }));
    mocks.requireConsumerClient.mockResolvedValue({
      clientId: "example-client",
      productId: "example-product",
      selfRegistrationEnabled: true,
    });
    mocks.readConsumerJsonBody.mockImplementation(async (request: Request) => request.json());
    mocks.consumeConsumerVerificationQuota.mockResolvedValue(true);
    mocks.selfServiceProjectSignupsOpen.mockResolvedValue(false);
  });

  it("gates a configured product even when it is not Sentry8", async () => {
    const response = await POST(registrationRequest());

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "self_service_signups_paused" });
    expect(mocks.registerAccount).not.toHaveBeenCalled();
  });

  it("leaves unconfigured products on the ordinary registration path", async () => {
    mocks.requireConsumerClient.mockResolvedValue({
      clientId: "ordinary-client",
      productId: "ordinary-product",
      selfRegistrationEnabled: true,
    });
    mocks.consumeConsumerVerificationQuota.mockResolvedValue(false);

    const response = await POST(registrationRequest());

    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ accepted: true });
    expect(mocks.selfServiceProjectSignupsOpen).not.toHaveBeenCalled();
  });
});
