import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConsumerSelfServiceProjectPolicy } from "../../src/lib/auth/consumer-policy";

vi.mock("server-only", () => ({}));

import {
  selfServiceProjectResourceId,
  selfServiceProjectSignupsOpen,
} from "../../src/lib/auth/self-service-project";

const projectPolicy: ConsumerSelfServiceProjectPolicy = {
  resourceIdPrefix: "configured-product-personal",
  signupsStatusUrlEnvVar: "CONFIGURED_PRODUCT_SELF_SERVICE_STATUS_URL",
  waitlistPath: "/self-service-waitlist",
};

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("self-service project policy helpers", () => {
  it("builds a stable personal project ID from the configured product namespace", () => {
    const suffix = createHash("sha256").update("subject-1").digest("hex").slice(0, 24);
    expect(selfServiceProjectResourceId(projectPolicy, "subject-1" as never)).toBe(
      `configured-product-personal-${suffix}`,
    );
  });

  it("uses the status URL environment variable selected by the product policy", async () => {
    vi.stubEnv(
      "CONFIGURED_PRODUCT_SELF_SERVICE_STATUS_URL",
      "https://status.example.test/signups",
    );
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ signupsOpen: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(selfServiceProjectSignupsOpen(projectPolicy)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      new URL("https://status.example.test/signups"),
      expect.objectContaining({ cache: "no-store", redirect: "error" }),
    );
  });

  it("fails closed when the configured product status URL is missing", async () => {
    vi.stubEnv("CONFIGURED_PRODUCT_SELF_SERVICE_STATUS_URL", "");

    await expect(selfServiceProjectSignupsOpen(projectPolicy)).resolves.toBe(false);
  });

  it("coalesces and briefly caches signup status checks", async () => {
    vi.useFakeTimers();
    vi.stubEnv(
      "CONFIGURED_PRODUCT_SELF_SERVICE_STATUS_URL",
      "https://status.example.test/signups/cached",
    );
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ signupsOpen: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(
      Promise.all([
        selfServiceProjectSignupsOpen(projectPolicy),
        selfServiceProjectSignupsOpen(projectPolicy),
        selfServiceProjectSignupsOpen(projectPolicy),
      ]),
    ).resolves.toEqual([true, true, true]);
    await expect(selfServiceProjectSignupsOpen(projectPolicy)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(5_001);
    await expect(selfServiceProjectSignupsOpen(projectPolicy)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
