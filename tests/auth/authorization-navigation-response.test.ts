import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { authorizationNavigationResponse } from "@/lib/auth/authorization-navigation-response";
import { proxy } from "@/proxy";

afterEach(() => vi.unstubAllEnvs());

describe("authorization navigation", () => {
  it("renders a non-cacheable, escaped navigation document", async () => {
    const response = authorizationNavigationResponse("https://app.example.test/callback?code=abc&state=xyz")!;
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("content-security-policy")).toContain("form-action 'none'");
    const html = await response.text();
    expect(html).toContain('http-equiv="refresh" content="0;url=https://app.example.test/callback?code=abc&amp;state=xyz"');
    expect(html).toContain('href="https://app.example.test/callback?code=abc&amp;state=xyz"');
  });

  it.each(["/login?error=sso", "javascript:alert(1)", "https://user:pass@app.example.test/"])(
    "leaves non-callback redirects to the normal redirect handler: %s", (destination) => {
      expect(authorizationNavigationResponse(destination)).toBeNull();
    },
  );

  it.each(["/login?next=%2Foauth%2Fauthorize", "/oauth/authorize?redirect_uri=https%3A%2F%2Fapp.example.test%2Fcb%3Bsandbox"])(
    "keeps OAuth forms same-origin at %s", async (path) => {
      vi.stubEnv("PERMINISTER_DEPLOYMENT_PROFILE", "self-hosted");
      const response = await proxy(new NextRequest(`https://identity.example.test${path}`));
      expect(response.headers.get("content-security-policy")).toContain("form-action 'self';");
      expect(response.headers.get("content-security-policy")).not.toContain(";sandbox");
    },
  );
});
