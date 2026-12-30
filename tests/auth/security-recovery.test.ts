import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listRecords: vi.fn(),
  listSecurityStatePaths: vi.fn(),
  deleteSecurityState: vi.fn(),
  persistRecord: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("../../src/lib/auth/service/persistence", () => ({
  store: () => ({
    listRecords: mocks.listRecords,
    listSecurityStatePaths: mocks.listSecurityStatePaths,
    deleteSecurityState: mocks.deleteSecurityState,
  }),
  persistRecord: mocks.persistRecord,
}));

import { POST } from "../../src/app/api/operations/security-recovery/reset-after-restore/route";

describe("restore security reset", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("VERCEL", "");
    vi.stubEnv("PERMINISTER_WRITER_MODE", "true");
    vi.stubEnv("PERMINISTER_ALLOW_SECURITY_RECOVERY", "true");
    vi.stubEnv("PERMINISTER_SECURITY_RECOVERY_KEY", "a".repeat(32));
    mocks.listRecords.mockResolvedValue([{ record: { subjectId: "subject", authVersion: 3 } }]);
    mocks.listSecurityStatePaths.mockResolvedValue(["mfa/factors/subject.json", "policies/client.json"]);
  });
  afterEach(() => vi.unstubAllEnvs());

  function request() {
    return new Request("https://private.example/api/operations/security-recovery/reset-after-restore", {
      method: "POST", headers: { "x-perminister-security-recovery-key": "a".repeat(32) },
    });
  }

  it("requires the private recovery runtime and key", async () => {
    vi.stubEnv("VERCEL", "1");
    expect((await POST(request())).status).toBe(403);
    expect(mocks.persistRecord).not.toHaveBeenCalled();
  });

  it("invalidates restored sessions and removes MFA state while preserving policies", async () => {
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(mocks.persistRecord).toHaveBeenCalledWith(
      expect.objectContaining({ authVersion: 4 }), "identity.restore-session-reset", { kind: "system" },
    );
    expect(mocks.deleteSecurityState).toHaveBeenCalledOnce();
    expect(mocks.deleteSecurityState).toHaveBeenCalledWith("mfa/factors/subject.json");
  });

  it("reports failure if the reset cannot complete", async () => {
    mocks.persistRecord.mockRejectedValueOnce(new Error("Storage unavailable"));
    expect((await POST(request())).status).toBe(503);
    expect(mocks.deleteSecurityState).not.toHaveBeenCalled();
  });
});
