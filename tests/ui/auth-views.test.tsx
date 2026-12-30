// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(cleanup);

vi.mock("@/components/site-shell", () => ({ Brand: () => null, SiteHeader: () => null, SiteFooter: () => null }));
vi.mock("@/components/theme-control", () => ({ ThemeControl: () => null }));

import { AuthorizationView } from "@/components/authorization-view";
import { InvitationView } from "@/components/invitation-view";

describe("authorization and invitation views", () => {
  it("does not render a separate authorization confirmation step", () => {
    render(<AuthorizationView error="" />);
    expect(screen.getByRole("heading", { name: "Sign-in request unavailable" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Continue to/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("invalid or expired");
  });
  it("shows a useful error if Perminister cannot issue the authorization code", () => {
    render(<AuthorizationView error="unavailable" />);
    expect(screen.getByRole("heading", { name: "Sign-in temporarily unavailable" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain("Return to the product and try again");
  });
  it("displays the redirect destination and unverified warning for public OAuth clients", () => {
    render(
      <AuthorizationView
        error=""
        signedInAs="alex@example.test"
        selectedSubjectId="preview-subject"
        authorization={{
          clientId: "11111111-1111-4111-8111-111111111111",
          consumerClientId: "22222222-2222-4222-8222-222222222222" as never,
          clientName: "Third-Party CLI",
          publicClient: true,
          redirectUri: "https://cli.thirdparty.example/callback",
          resource: "https://mcp.example.com/mcp/default",
          responseType: "code",
          state: "s".repeat(43),
          nonce: null,
          scope: "example-product:project:read",
          scopes: ["example-product:project:read"],
          prompt: null,
          codeChallenge: "c".repeat(43),
        }}
      />,
    );
    expect(screen.getByText(/Unverified third-party application/i)).toBeTruthy();
    expect(screen.getByText("https://cli.thirdparty.example")).toBeTruthy();
    const form = screen.getByRole("button", { name: "Allow access" }).closest("form");
    expect(new FormData(form!).get("expected_subject_id")).toBe("preview-subject");
  });
  it("renders the signed-in invitation form and preserves its action", () => {
    render(
      <InvitationView
        token="synthetic"
        hasToken
        current={{ subject: { primaryEmail: "alex@example.test" } }}
      />,
    );
    expect(
      screen
        .getByRole("button", { name: "Accept invitation" })
        .closest("form")
        ?.getAttribute("action"),
    ).toBe("/actions/acceptOrganizationInvitationAction");
  });
});
