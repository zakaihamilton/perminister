import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const target = vi.hoisted(() => vi.fn());
vi.mock("../../src/lib/auth/service/invitation-preverification", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/lib/auth/service/invitation-preverification")>(),
  invitationFormActionOrigin: target,
}));

import { proxy } from "../../src/proxy";

afterEach(() => {
  vi.unstubAllEnvs();
  target.mockReset();
});

describe("invitation document CSP", () => {
  it.each([
    ["/accept-invitation?token=valid", "self-hosted"],
    ["/register?invitationToken=valid", "self-hosted"],
    ["/accept-invitation?token=valid", "vercel"],
    ["/register?invitationToken=valid", "vercel"],
  ])("adds the validated origin on %s in %s mode", async (path, mode) => {
    vi.stubEnv("PERMINISTER_DEPLOYMENT_PROFILE", mode === "self-hosted" ? "self-hosted" : "");
    vi.stubEnv("VERCEL", mode === "vercel" ? "1" : "");
    vi.stubEnv("VERCEL_ENV", "production");
    target.mockResolvedValue("https://verified.example.test");
    const response = await proxy(new NextRequest(`https://auth.example.test${path}`));
    expect(target).toHaveBeenCalledWith("valid");
    expect(response.headers.get("Content-Security-Policy")).toContain(
      "form-action 'self' https://verified.example.test;",
    );
  });

  it.each(["/accept-invitation?token=a&token=b", "/login?token=valid", "/accept-invitation"])(
    "keeps other or ambiguous requests self-only at %s", async (path) => {
      vi.stubEnv("PERMINISTER_DEPLOYMENT_PROFILE", "self-hosted");
      const response = await proxy(new NextRequest(`https://auth.example.test${path}`));
      expect(target).not.toHaveBeenCalled();
      expect(response.headers.get("Content-Security-Policy")).toContain("form-action 'self';");
    },
  );

  it("fails closed when the invitation lookup fails", async () => {
    vi.stubEnv("PERMINISTER_DEPLOYMENT_PROFILE", "self-hosted");
    target.mockRejectedValue(new Error("unavailable"));
    const response = await proxy(new NextRequest("https://auth.example.test/accept-invitation?token=valid"));
    expect(response.headers.get("Content-Security-Policy")).toContain("form-action 'self';");
  });
});
