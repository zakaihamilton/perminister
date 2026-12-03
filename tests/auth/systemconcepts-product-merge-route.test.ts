import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  merge: vi.fn(async (apply: boolean) => ({ applied: apply, unresolvedConflicts: [] })),
}));

vi.mock("@/lib/auth/service", () => ({
  mergeSystemConceptsLegacyProduct: mocks.merge,
}));

describe("System Concepts product merge endpoint", () => {
  let post: typeof import("../../src/app/api/auth/systemconcepts-product-merge/route").POST;
  const previousEnabled = process.env.PERMINISTER_ENABLE_SYSTEMCONCEPTS_PRODUCT_MERGE;
  const previousSecret = process.env.PERMINISTER_SYSTEMCONCEPTS_PRODUCT_MERGE_SECRET;

  beforeEach(async () => {
    vi.resetModules();
    mocks.merge.mockClear();
    process.env.PERMINISTER_ENABLE_SYSTEMCONCEPTS_PRODUCT_MERGE = "true";
    process.env.PERMINISTER_SYSTEMCONCEPTS_PRODUCT_MERGE_SECRET = "m".repeat(40);
    ({ POST: post } = await import("../../src/app/api/auth/systemconcepts-product-merge/route"));
  });

  afterEach(() => {
    if (previousEnabled === undefined) delete process.env.PERMINISTER_ENABLE_SYSTEMCONCEPTS_PRODUCT_MERGE;
    else process.env.PERMINISTER_ENABLE_SYSTEMCONCEPTS_PRODUCT_MERGE = previousEnabled;
    if (previousSecret === undefined) delete process.env.PERMINISTER_SYSTEMCONCEPTS_PRODUCT_MERGE_SECRET;
    else process.env.PERMINISTER_SYSTEMCONCEPTS_PRODUCT_MERGE_SECRET = previousSecret;
  });

  function request(body: unknown, secret = "m".repeat(40)) {
    return new Request("https://perminister.example/api/auth/systemconcepts-product-merge", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-perminister-migration-secret": secret,
      },
      body: JSON.stringify(body),
    });
  }

  it("hides the endpoint when the migration flag or secret is not valid", async () => {
    process.env.PERMINISTER_ENABLE_SYSTEMCONCEPTS_PRODUCT_MERGE = "false";

    const response = await post(request({ apply: false }));

    expect(response.status).toBe(404);
    expect(mocks.merge).not.toHaveBeenCalled();
  });

  it("accepts an authorized dry run and returns no-store results", async () => {
    const response = await post(request({ apply: false }));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({ applied: false, unresolvedConflicts: [] });
    expect(mocks.merge).toHaveBeenCalledWith(false);
  });

  it("rejects extra request fields", async () => {
    const response = await post(request({ apply: true, dryRun: false }));

    expect(response.status).toBe(400);
    expect(mocks.merge).not.toHaveBeenCalled();
  });
});
