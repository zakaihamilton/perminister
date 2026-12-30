import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ getCurrentSession: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth/service", () => mocks);

import { handleContinueAccount } from "@/lib/auth/continue-account-handler";

const next = "/oauth/authorize?client_id=example&prompt=select_account";

function request(returnTo = next, headers: Record<string, string> = { "sec-fetch-site": "same-origin" }) {
  return new Request("https://identity.example/login/continue", {
    method: "POST", headers,
    body: new URLSearchParams({ next: returnTo, expected_subject_id: "first" }),
  });
}

describe("continuing a selected account", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.getCurrentSession.mockResolvedValue({ subject: { subjectId: "first" } });
  });

  it("continues only with the account shown and removes the selection prompt", async () => {
    const response = await handleContinueAccount(request());
    expect(response.headers.get("location")).toBe("https://identity.example/oauth/authorize?client_id=example");
  });

  it("returns to selection when another tab changed the account or the session expired", async () => {
    for (const session of [{ subject: { subjectId: "second" } }, null]) {
      mocks.getCurrentSession.mockResolvedValue(session);
      const response = await handleContinueAccount(request());
      const location = new URL(response.headers.get("location")!);
      expect(location.pathname).toBe("/login");
      expect(location.searchParams.get("next")).toBe(next);
    }
  });

  it("rejects cross-origin requests and unsafe return destinations", async () => {
    const crossOrigin = await handleContinueAccount(request(next, {
      origin: "https://evil.example", host: "identity.example", "sec-fetch-site": "cross-site",
    }));
    const unsafe = await handleContinueAccount(request("https://evil.example/oauth/authorize?prompt=select_account"));
    expect(crossOrigin.headers.get("location")).toContain("/login?error=request");
    expect(unsafe.headers.get("location")).toContain("/login?error=request");
    expect(mocks.getCurrentSession).not.toHaveBeenCalled();
  });
});
