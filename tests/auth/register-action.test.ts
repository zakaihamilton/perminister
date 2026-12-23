import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  consumerAuthRequestContext: vi.fn(),
  consumerProductPolicy: vi.fn(),
  selfServiceProjectSignupsOpen: vi.fn(),
  redirect: vi.fn((destination: string): never => {
    throw new Error(`REDIRECT:${destination}`);
  }),
  registerAccount: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/auth/consumer-auth-request-context", () => ({
  consumerAuthRequestContext: mocks.consumerAuthRequestContext,
}));
vi.mock("@/lib/auth/consumer-policy", () => ({
  consumerProductPolicy: mocks.consumerProductPolicy,
}));
vi.mock("@/lib/auth/self-service-project", () => ({
  selfServiceProjectSignupsOpen: mocks.selfServiceProjectSignupsOpen,
}));
vi.mock("@/lib/auth/coordination", () => ({
  consumePasswordRecoveryRateLimit: vi.fn(),
  passwordRecoveryRequesterKey: vi.fn(),
}));
vi.mock("@/lib/auth/mail", () => ({
  browserOriginFromHeaders: vi.fn(),
  isMailDeliveryConfigured: vi.fn(),
  sendRecoveryEmail: vi.fn(),
  sendVerificationEmail: vi.fn(),
}));
vi.mock("@/lib/auth/service", () => ({
  acceptOrganizationInvitation: vi.fn(),
  completeEmailAction: vi.fn(),
  consumeEmailVerificationRateLimit: vi.fn(),
  consumeRegistrationRequestRateLimit: vi.fn(),
  createSession: vi.fn(),
  getCurrentSession: vi.fn(),
  hasActiveInvitationForEmail: vi.fn(),
  issueEmailAction: vi.fn(),
  issueRecoveryAction: vi.fn(),
  registerAccount: mocks.registerAccount,
  setSessionCookie: vi.fn(),
}));
vi.mock("@/app/actions/shared", () => ({
  dashboardReturnTo: vi.fn(),
  firstValue: (formData: FormData, name: string) => formData.get(name)?.toString() ?? "",
  publicActionError: vi.fn(),
}));

import { registerAction } from "@/app/actions/auth";

const next = "/oauth/authorize?client_id=sentry8-client&state=opaque-state";

function formData() {
  const data = new FormData();
  data.set("email", "alex@example.test");
  data.set("password", "a-long-enough-password");
  data.set("confirmPassword", "a-long-enough-password");
  data.set("invitationToken", "opaque-invitation-token");
  data.set("next", next);
  return data;
}

function redirectedUrl(): URL {
  const destination = mocks.redirect.mock.calls[0]?.[0];
  expect(destination).toBeDefined();
  return new URL(destination as string, "https://perminister.test");
}

describe("self-service project registration gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.consumerProductPolicy.mockImplementation((productId: string) => ({
      selfServiceProject: ["sentry8", "example-product"].includes(productId)
        ? {
            resourceIdPrefix: `${productId}-personal`,
            signupsStatusUrlEnvVar: `${productId.toUpperCase()}_SELF_SERVICE_STATUS_URL`,
            waitlistPath: "/self-service-waitlist",
          }
        : null,
    }));
    mocks.consumerAuthRequestContext.mockResolvedValue({
      next,
      client: { productId: "sentry8", selfRegistrationEnabled: true },
      authorization: { clientId: "sentry8-client" },
    });
    mocks.selfServiceProjectSignupsOpen.mockResolvedValue(false);
  });

  it("preserves OAuth and invitation context when signups are paused", async () => {
    await expect(registerAction(formData())).rejects.toThrow("REDIRECT:");

    const destination = redirectedUrl();
    expect(destination.pathname).toBe("/register");
    expect(destination.searchParams.get("error")).toBe("self-service-signups-paused");
    expect(destination.searchParams.get("next")).toBe(next);
    expect(destination.searchParams.get("invitationToken")).toBe("opaque-invitation-token");
    expect(mocks.registerAccount).not.toHaveBeenCalled();
  });

  it("preserves OAuth and invitation context when self-registration is disabled", async () => {
    mocks.consumerAuthRequestContext.mockResolvedValue({
      next,
      client: { productId: "sentry8", selfRegistrationEnabled: false },
      authorization: { clientId: "sentry8-client" },
    });

    await expect(registerAction(formData())).rejects.toThrow("REDIRECT:");

    const destination = redirectedUrl();
    expect(destination.searchParams.get("error")).toBe("registration-unavailable");
    expect(destination.searchParams.get("next")).toBe(next);
    expect(destination.searchParams.get("invitationToken")).toBe("opaque-invitation-token");
    expect(mocks.registerAccount).not.toHaveBeenCalled();
  });

  it("applies the same gate to another product that opts in", async () => {
    mocks.consumerAuthRequestContext.mockResolvedValue({
      next,
      client: { productId: "example-product", selfRegistrationEnabled: true },
      authorization: { clientId: "example-product-client" },
    });

    await expect(registerAction(formData())).rejects.toThrow("REDIRECT:");

    expect(redirectedUrl().searchParams.get("error")).toBe("self-service-signups-paused");
    expect(mocks.selfServiceProjectSignupsOpen).toHaveBeenCalledWith(
      expect.objectContaining({ resourceIdPrefix: "example-product-personal" }),
    );
    expect(mocks.registerAccount).not.toHaveBeenCalled();
  });

  it("leaves products without the capability on the ordinary registration flow", async () => {
    mocks.consumerAuthRequestContext.mockResolvedValue({
      next,
      client: { productId: "ordinary-product", selfRegistrationEnabled: true },
      authorization: { clientId: "ordinary-product-client" },
    });

    await expect(registerAction(formData())).rejects.toThrow("REDIRECT:");

    expect(mocks.selfServiceProjectSignupsOpen).not.toHaveBeenCalled();
    expect(redirectedUrl().searchParams.get("error")).not.toBe("self-service-signups-paused");
  });
});
