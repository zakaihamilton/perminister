import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  consumerAuthRequestContext: vi.fn(),
  consumerSignupStatus: vi.fn(),
  redirect: vi.fn((destination: string): never => {
    throw new Error(`REDIRECT:${destination}`);
  }),
  registerAccount: vi.fn(),
  hasActiveInvitationForEmail: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("next/headers", () => ({ headers: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/auth/consumer-auth-request-context", () => ({
  consumerAuthRequestContext: mocks.consumerAuthRequestContext,
}));
vi.mock("@/lib/auth/self-service", () => ({
  consumerSignupStatus: mocks.consumerSignupStatus,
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
  hasActiveInvitationForEmail: mocks.hasActiveInvitationForEmail,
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

const next = "/oauth/authorize?client_id=example-product-client&state=opaque-state";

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

describe("Consumer registration gate", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.consumerAuthRequestContext.mockResolvedValue({
      next,
      client: { consumerClientId: "client-1", productId: "example-product", selfRegistrationEnabled: true },
      authorization: { clientId: "example-product-client" },
    });
    mocks.consumerSignupStatus.mockResolvedValue({ open: false, waitlistUrl: null });
    mocks.hasActiveInvitationForEmail.mockResolvedValue(false);
  });

  it("preserves consumer context when signups are paused", async () => {
    await expect(registerAction(formData())).rejects.toThrow("REDIRECT:");

    const destination = redirectedUrl();
    expect(destination.pathname).toBe("/register");
    expect(destination.searchParams.get("error")).toBe("self-service-signups-paused");
    expect(destination.searchParams.get("next")).toBe(next);
    expect(destination.searchParams.get("invitationToken")).toBe("opaque-invitation-token");
    expect(mocks.registerAccount).not.toHaveBeenCalled();
  });

  it("preserves consumer context when self-registration is disabled", async () => {
    mocks.consumerAuthRequestContext.mockResolvedValue({
      next,
      client: { consumerClientId: "client-1", productId: "example-product", selfRegistrationEnabled: false },
      authorization: { clientId: "example-product-client" },
    });

    await expect(registerAction(formData())).rejects.toThrow("REDIRECT:");

    const destination = redirectedUrl();
    expect(destination.searchParams.get("error")).toBe("registration-unavailable");
    expect(destination.searchParams.get("next")).toBe(next);
    expect(destination.searchParams.get("invitationToken")).toBe("opaque-invitation-token");
    expect(mocks.registerAccount).not.toHaveBeenCalled();
  });
  it("allows an invited user to continue when public registration is disabled", async () => {
    mocks.consumerAuthRequestContext.mockResolvedValue({
      next,
      client: { consumerClientId: "client-1", productId: "example-product", selfRegistrationEnabled: false },
      authorization: { clientId: "example-product-client" },
    });
    mocks.hasActiveInvitationForEmail.mockResolvedValue(true);
    const data = formData();
    data.set("confirmPassword", "different");
    await expect(registerAction(data)).rejects.toThrow("REDIRECT:");
    expect(redirectedUrl().searchParams.get("error")).toBe("password-mismatch");
    expect(mocks.consumerSignupStatus).not.toHaveBeenCalled();
  });

});
