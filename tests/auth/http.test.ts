import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isSameOriginBrowserRequest,
  noStoreJsonResponse,
  publicRedirectResponse,
} from "@/lib/auth/http";

afterEach(() => vi.unstubAllEnvs());

describe("no-store JSON responses", () => {
  it("sets cache headers on JSON responses", async () => {
    const response = noStoreJsonResponse({ active: false });

    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Pragma")).toBe("no-cache");
    expect(await response.json()).toEqual({ active: false });
  });

  it("adds an authentication challenge only to unauthorized responses", () => {
    const unauthorized = noStoreJsonResponse(
      { error: "invalid_client" },
      401,
      'Basic realm="Perminister OIDC token endpoint"',
    );
    const badRequest = noStoreJsonResponse({ error: "invalid_request" }, 400);

    expect(unauthorized.headers.get("WWW-Authenticate")).toBe(
      'Basic realm="Perminister OIDC token endpoint"',
    );
    expect(badRequest.headers.has("WWW-Authenticate")).toBe(false);
  });

  it("ignores spoofed write-proxy origin headers in self-hosted mode", () => {
    vi.stubEnv("PERMINISTER_DEPLOYMENT_PROFILE", "self-hosted");
    vi.stubEnv("PERMINISTER_PUBLIC_ORIGIN", "https://auth.company.example");
    const request = new Request("https://auth.company.example/login/submit", {
      method: "POST",
      headers: {
        host: "auth.company.example",
        origin: "https://attacker.example",
        "x-perminister-public-host": "attacker.example",
        "x-perminister-public-proto": "https",
      },
    });

    const redirect = publicRedirectResponse(request, "/login?error=request");
    expect(redirect.headers.get("Location")).toBe(
      "https://auth.company.example/login?error=request",
    );
    expect(isSameOriginBrowserRequest(request)).toBe(false);
  });

  it("honors write-proxy origin headers when running in writer mode", () => {
    vi.stubEnv("PERMINISTER_WRITER_MODE", "true");
    const request = new Request("https://writer.internal/login/submit", {
      method: "POST",
      headers: {
        host: "writer.internal",
        origin: "https://www.perminister.com",
        "x-perminister-public-host": "www.perminister.com",
        "x-perminister-public-proto": "https",
      },
    });

    const redirect = publicRedirectResponse(request, "/dashboard");
    expect(redirect.headers.get("Location")).toBe("https://www.perminister.com/dashboard");
    expect(isSameOriginBrowserRequest(request)).toBe(true);
  });
});
