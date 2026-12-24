// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authPageContext: vi.fn(),
  consumerSignupStatus: vi.fn(),
  getCurrentSession: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/auth-page-context", () => ({ authPageContext: mocks.authPageContext }));
vi.mock("@/lib/auth/self-service", () => ({ consumerSignupStatus: mocks.consumerSignupStatus }));
vi.mock("@/lib/auth/service", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/components/auth-page-frame", () => ({
  AuthPageFrame: ({ children }: { children: React.ReactNode }) => <main>{children}</main>,
}));
vi.mock("panel-frame-ui", () => ({
  AuthCard: ({ children }: { children: React.ReactNode }) => <section>{children}</section>,
}));
vi.mock("@/components/auth-page-feedback", () => ({ AuthPageFeedback: () => null }));
vi.mock("@/components/password-field", () => ({
  PasswordField: ({ name }: { name: string }) => <input name={name} type="password" />,
}));

import RegisterPage from "@/app/register/page";

async function renderPage(invitationToken?: string) {
  const page = await RegisterPage({ searchParams: Promise.resolve({ invitationToken }) });
  render(page);
}

describe("consumer registration page", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.authPageContext.mockResolvedValue({
      params: {},
      next: "/oauth/authorize",
      authorization: { clientId: "client-1" },
      client: { consumerClientId: "client-1", productId: "example-product", selfRegistrationEnabled: true },
    });
    mocks.getCurrentSession.mockResolvedValue(null);
  });
  afterEach(cleanup);

  it("shows the configured waitlist when signups are paused", async () => {
    mocks.consumerSignupStatus.mockResolvedValue({
      open: false, waitlistUrl: "https://app.example.test/waitlist",
    });
    await renderPage();
    expect(screen.getByRole("link", { name: "Join the waitlist" }).getAttribute("href"))
      .toBe("https://app.example.test/waitlist");
    expect(screen.queryByRole("button", { name: "Create account" })).toBeNull();
  });

  it("shows the registration form when signups are open", async () => {
    mocks.consumerSignupStatus.mockResolvedValue({ open: true, waitlistUrl: null });
    await renderPage();
    expect(screen.getByRole("button", { name: "Create account" })).toBeTruthy();
  });

  it("allows an invitation form when public registration is disabled", async () => {
    mocks.authPageContext.mockResolvedValue({
      params: { invitationToken: "invite" },
      next: "/oauth/authorize",
      authorization: { clientId: "client-1" },
      client: { consumerClientId: "client-1", productId: "example-product", selfRegistrationEnabled: false },
    });
    await renderPage("invite");
    expect(screen.getByRole("button", { name: "Create account" })).toBeTruthy();
    expect(mocks.consumerSignupStatus).not.toHaveBeenCalled();
  });
});
