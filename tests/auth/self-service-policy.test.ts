import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { consumerSignupStatus, personalProjectId } from "@/lib/auth/self-service";

const clientId = "11111111-1111-4111-8111-111111111111";
function configure(policy: unknown) {
  vi.stubEnv("PERMINISTER_SELF_SERVICE_POLICIES", JSON.stringify({ [clientId]: policy }));
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("consumer signup policies", () => {
  it("leaves unconfigured clients open", async () => {
    vi.stubEnv("PERMINISTER_SELF_SERVICE_POLICIES", "");
    await expect(consumerSignupStatus(clientId)).resolves.toEqual({ open: true, waitlistUrl: null });
  });

  it("requires an explicit true from the configured endpoint", async () => {
    configure({ statusUrl: "https://app.example.test/status", waitlistUrl: "https://app.example.test/waitlist" });
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ signupsOpen: "true" }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(consumerSignupStatus(clientId)).resolves.toEqual({
      open: false, waitlistUrl: "https://app.example.test/waitlist",
    });
    expect(fetchMock).toHaveBeenCalledWith("https://app.example.test/status", expect.objectContaining({
      cache: "no-store", redirect: "error",
    }));
    configure({ statusUrl: "https://app.example.test/open" });
    fetchMock.mockResolvedValue(Response.json({ signupsOpen: true }));
    await expect(consumerSignupStatus(clientId)).resolves.toEqual({ open: true, waitlistUrl: null });
  });

  it("fails closed on errors and invalid configuration", async () => {
    configure({ statusUrl: "https://app.example.test/offline" });
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", fetchMock);
    expect((await consumerSignupStatus(clientId)).open).toBe(false);
    configure({ statusUrl: "http://private.example.test/status" });
    expect((await consumerSignupStatus(clientId)).open).toBe(false);
    vi.stubEnv("PERMINISTER_SELF_SERVICE_POLICIES", "{");
    expect((await consumerSignupStatus(clientId)).open).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
  it("coalesces requests and refreshes the status after five seconds", async () => {
    vi.useFakeTimers();
    try {
      configure({ statusUrl: "https://app.example.test/cached" });
      const fetchMock = vi.fn().mockImplementation(async () => Response.json({ signupsOpen: true }));
      vi.stubGlobal("fetch", fetchMock);
      await Promise.all([consumerSignupStatus(clientId), consumerSignupStatus(clientId)]);
      await consumerSignupStatus(clientId);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(5_001);
      await consumerSignupStatus(clientId);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

});

it("derives stable, bounded project identifiers", () => {
  const suffix = createHash("sha256").update("subject-1").digest("hex").slice(0, 24);
  expect(personalProjectId("Example", "subject-1")).toBe(`example-personal-${suffix}`);
  expect(personalProjectId("a".repeat(128), "subject-1")).toHaveLength(128);
  expect(personalProjectId("example", "subject-2")).not.toBe(personalProjectId("example", "subject-1"));
});
