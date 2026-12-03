import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  completeRequiredPasswordChange: vi.fn(),
  createConsumerSession: vi.fn(),
  consumePasswordRecoveryRateLimit: vi.fn(),
  client: {
    clientId: "11111111-1111-4111-8111-111111111111",
    productId: "sentry8",
    sessionLifetimeMs: 30 * 24 * 60 * 60 * 1000,
  },
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/consumer-route", () => ({
  requireConsumerClientJsonObjectBody: async (request: Request) => ({
    client: mocks.client,
    body: await request.json(),
  }),
}));
vi.mock("@/lib/auth/coordination", () => ({
  passwordRecoveryRequesterKey: () => "ip:127.0.0.1",
  consumePasswordRecoveryRateLimit: mocks.consumePasswordRecoveryRateLimit,
}));
vi.mock("@/lib/auth/sentry8-consumer", () => ({
  isSentry8ConsumerClient: (clientId: string, productId: string) =>
    clientId === "11111111-1111-4111-8111-111111111111" && productId === "sentry8",
}));
vi.mock("@/lib/auth/service", () => ({
  completeRequiredPasswordChange: mocks.completeRequiredPasswordChange,
  createConsumerSession: mocks.createConsumerSession,
}));
vi.mock("@/lib/auth/performance", () => ({
  withApiRoutePerformance: (_name: string, handler: (request: Request) => unknown) => handler,
}));

import { POST } from "@/app/api/auth/consumer/password/setup/route";

function setupRequest(overrides: Record<string, unknown> = {}) {
  return new Request("https://perminister.example/api/auth/consumer/password/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: "person@example.com",
      currentPassword: "temporary-password",
      newPassword: "user-chosen-password",
      ...overrides,
    }),
  });
}

describe("POST /api/auth/consumer/password/setup", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.client.clientId = "11111111-1111-4111-8111-111111111111";
    mocks.client.productId = "sentry8";
    mocks.consumePasswordRecoveryRateLimit.mockResolvedValue(true);
    mocks.completeRequiredPasswordChange.mockResolvedValue({
      subjectId: "22222222-2222-4222-8222-222222222222",
    });
    mocks.createConsumerSession.mockResolvedValue({
      token: "fresh-session-token",
      session: { expiresAt: "2030-01-01T00:00:00.000Z" },
    });
  });

  it("changes the password and returns a fresh session to the Sentry8 client", async () => {
    const response = await POST(setupRequest());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      passwordChanged: true,
      sessionToken: "fresh-session-token",
      session: { expiresAt: "2030-01-01T00:00:00.000Z" },
    });
    expect(mocks.completeRequiredPasswordChange).toHaveBeenCalledWith(
      "person@example.com",
      "temporary-password",
      "user-chosen-password",
      { minimumLength: 8 },
    );
    expect(mocks.createConsumerSession).toHaveBeenCalledWith(
      "22222222-2222-4222-8222-222222222222",
      mocks.client.clientId,
      "sentry8",
      mocks.client.sessionLifetimeMs,
    );
  });

  it("does not issue a session for a wrong temporary password", async () => {
    mocks.completeRequiredPasswordChange.mockRejectedValue(
      new Error("Current password is incorrect."),
    );

    const response = await POST(setupRequest());

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "current_password_incorrect" });
    expect(mocks.createConsumerSession).not.toHaveBeenCalled();
  });

  it("rejects stale setup requests", async () => {
    mocks.completeRequiredPasswordChange.mockRejectedValue(
      new Error("Required password setup is not pending."),
    );

    const response = await POST(setupRequest());

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "setup_not_required" });
    expect(mocks.createConsumerSession).not.toHaveBeenCalled();
  });

  it("does not expose this endpoint to other consumer clients", async () => {
    mocks.client.clientId = "33333333-3333-4333-8333-333333333333";

    const response = await POST(setupRequest());

    expect(response.status).toBe(404);
    expect(mocks.completeRequiredPasswordChange).not.toHaveBeenCalled();
    expect(mocks.createConsumerSession).not.toHaveBeenCalled();
  });
});

afterEach(() => vi.unstubAllEnvs());
