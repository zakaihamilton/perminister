import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  authPageContext: vi.fn(),
  getCurrentSession: vi.fn(),
  redirect: vi.fn((destination: string) => {
    throw new Error(`redirect:${destination}`);
  }),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/components/auth-page-frame", () => ({
  AuthPageFrame: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("next/navigation", () => ({ redirect: mocks.redirect }));
vi.mock("@/lib/auth/auth-page-context", () => ({ authPageContext: mocks.authPageContext }));
vi.mock("@/lib/auth/service", () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock("@/lib/auth/federated-oidc", () => ({
  federatedOidcLoginConfigured: () => false,
  federatedOidcLoginLabel: () => "Organization SSO",
}));

import LoginPage from "@/app/login/page";

describe("account selection at login", () => {
  const next = "/oauth/authorize?client_id=example&prompt=select_account";

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.authPageContext.mockResolvedValue({ params: {}, next, client: null, authorization: { clientId: "example" } });
    mocks.getCurrentSession.mockResolvedValue({ subject: { subjectId: "account-1", primaryEmail: "alex@example.test" } });
  });

  it("offers the current account and a sign-in form when selection is requested", async () => {
    const html = renderToStaticMarkup(await LoginPage({ searchParams: Promise.resolve({ next }) }));
    expect(html).toContain("Choose an account");
    expect(html).toContain("Continue as alex@example.test");
    expect(html).toContain('action="/login/submit"');
    expect(html).toContain('action="/login/continue"');
    expect(html).toContain('name="expected_subject_id" value="account-1"');
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it("continues ordinary sign-in with an existing session", async () => {
    mocks.authPageContext.mockResolvedValue({ params: {}, next: "/oauth/authorize?client_id=example", client: null, authorization: null });
    await expect(LoginPage({ searchParams: Promise.resolve({}) })).rejects.toThrow("redirect:/oauth/authorize?client_id=example");
  });
});
