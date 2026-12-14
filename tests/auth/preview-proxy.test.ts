import { unstable_doesMiddlewareMatch } from "next/experimental/testing/server";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { config, proxy } from "@/proxy";

afterEach(() => vi.unstubAllEnvs());

describe("preview write isolation", () => {
  it.each(["/ui-preview", "/ui-preview/auth", "/ui-preview/request", "/actions/verifyEmailAction"])(
    "matches %s",
    (url) => {
      expect(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url })).toBe(true);
    },
  );
  it.each(["/ui-preview", "/ui-preview/auth", "/ui-preview/request", "/actions/verifyEmailAction"])(
    "rejects writes to %s in preview mode",
    async (path) => {
      vi.stubEnv("NODE_ENV", "development");
      vi.stubEnv("PERMINISTER_UI_PREVIEW", "1");
      const response = await proxy(
        new NextRequest(`http://localhost:3217${path}`, { method: "POST" }),
      );
      expect(response.status).toBe(403);
    },
  );
  it("does not activate the preview guard in production", async () => {
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("PERMINISTER_UI_PREVIEW", "1");
    vi.stubEnv("VERCEL", "1");
    vi.stubEnv("VERCEL_ENV", "preview");
    const response = await proxy(
      new NextRequest("https://example.test/ui-preview", { method: "POST" }),
    );
    expect(response.status).not.toBe(403);
  });

  it("strips internal x-perminister proxy headers in self-hosted mode", async () => {
    vi.stubEnv("PERMINISTER_DEPLOYMENT_PROFILE", "self-hosted");
    const response = await proxy(
      new NextRequest("https://auth.company.example/login/submit", {
        method: "POST",
        headers: {
          "x-perminister-client-ip": "198.51.100.10",
          "x-perminister-public-host": "attacker.example",
          "x-perminister-public-proto": "https",
          "x-perminister-write-proxy-secret": "s".repeat(32),
        },
      }),
    );

    const overrides = response.headers.get("x-middleware-override-headers") ?? "";
    expect(overrides).not.toContain("x-perminister-client-ip");
    expect(overrides).not.toContain("x-perminister-public-host");
    expect(overrides).not.toContain("x-perminister-public-proto");
    expect(overrides).not.toContain("x-perminister-write-proxy-secret");
  });

  it("emits a per-request nonce-based CSP and replaces client-supplied x-nonce", async () => {
    vi.stubEnv("PERMINISTER_DEPLOYMENT_PROFILE", "self-hosted");
    const response = await proxy(
      new NextRequest("https://auth.company.example/login", {
        method: "GET",
        headers: {
          "x-nonce": "attacker-fixed-nonce",
        },
      }),
    );

    const csp = response.headers.get("Content-Security-Policy") ?? "";
    const forwardedNonce = response.headers.get("x-middleware-request-x-nonce");
    expect(forwardedNonce).toBeTruthy();
    expect(forwardedNonce).not.toBe("attacker-fixed-nonce");
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain(`'nonce-${forwardedNonce}'`);
    expect(csp).toContain("'strict-dynamic'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("form-action 'self'");
    expect(csp).toContain("upgrade-insecure-requests");
  });

  it("locks form-action to 'none' on /ui-preview and omits upgrade-insecure-requests on http", async () => {
    vi.stubEnv("NODE_ENV", "development");
    const response = await proxy(new NextRequest("http://localhost:3217/ui-preview", { method: "GET" }));
    const csp = response.headers.get("Content-Security-Policy") ?? "";
    expect(csp).toContain("form-action 'none'");
    expect(csp).toContain("'unsafe-eval'");
    expect(csp).not.toContain("upgrade-insecure-requests");
  });
});
