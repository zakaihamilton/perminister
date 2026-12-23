import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ConsumerSelfServiceProjectPolicy } from "../../src/lib/auth/consumer-policy";

vi.mock("server-only", () => ({}));

import {
  selfServiceProjectResourceId,
  selfServiceProjectSignupsOpen,
} from "../../src/lib/auth/self-service-project";

const sentry8Policy: ConsumerSelfServiceProjectPolicy = {
  resourceIdPrefix: "sentry8-personal",
  signupsStatusUrlEnvVar: "SENTRY8_SELF_SERVICE_STATUS_URL",
  waitlistPath: "/self-service-waitlist",
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("self-service project policy helpers", () => {
  it("preserves existing Sentry8 personal project IDs", () => {
    const suffix = createHash("sha256").update("subject-1").digest("hex").slice(0, 24);
    expect(selfServiceProjectResourceId(sentry8Policy, "subject-1" as never)).toBe(
      `sentry8-personal-${suffix}`,
    );
  });

  it("uses the status URL environment variable selected by the product policy", async () => {
    vi.stubEnv("SENTRY8_SELF_SERVICE_STATUS_URL", "https://status.example.test/signups");
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ signupsOpen: true }),
    });
    vi.stubGlobal("fetch", fetchMock);

    await expect(selfServiceProjectSignupsOpen(sentry8Policy)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      new URL("https://status.example.test/signups"),
      expect.objectContaining({ cache: "no-store", redirect: "error" }),
    );
  });

  it("fails closed when the configured product status URL is missing", async () => {
    vi.stubEnv("SENTRY8_SELF_SERVICE_STATUS_URL", "");

    await expect(selfServiceProjectSignupsOpen(sentry8Policy)).resolves.toBe(false);
  });
});
